import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { isWorkHistoryRecord, MEMORY_KIND_VALUES, MEMORY_STATUSES, WORK_HISTORY_SAVED_MESSAGE, WORK_HISTORY_TAG, WORK_HISTORY_TOOL_NAME, type MemoryStatus } from '../../shared/memory-contracts.ts'
import { researchMemory } from './memory-research.ts'
import { includeMemoryModeTools } from './mode.ts'
import type { MemoryService } from './service.ts'
import type { MemoryHit, MemoryKind, MemoryListOptions, MemoryRecord, SqliteMemoryStore } from './store.ts'
import { normalizeWorkHistoryContent, workHistoryMemoryTitle } from './work-history.ts'

export const MEMORY_TOOL_NAMES = {
  projects: 'memory_projects', write: 'memory_write', read: 'memory_read', update: 'memory_update', delete: 'memory_delete',
  list: 'memory_list', search: 'memory_search', vectorSearch: 'memory_vector_search',
} as const

function jsonOutput(render: (value: unknown) => string) {
  return {
    schema: { type: 'json' } as const,
    render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: render(value) }],
  }
}

const MEMORY_OUTPUT = jsonOutput(value => JSON.stringify(value))

const filters = {
  kind: { type: 'string' as const, enum: [...MEMORY_KIND_VALUES] },
  tag: { type: 'string' as const },
  limit: { type: 'number' as const, description: 'Total results across all selected projects (1–100; default 12).' },
}
const identity = {
  id: { type: 'string' as const, required: true },
  revision: { type: 'number' as const, required: true, description: 'Current revision. On mismatch, re-read in the same project and reconsider the edit.' },
} as const
const tags = { type: 'array' as const, items: { type: 'string' as const }, description: 'Reuse project tags. Never add work-history.' }
const project = { type: 'string' as const, description: 'Use a direct subproject path from memory_projects, the session overview or a search result. Omit for the current project ("."). Deeper descendants are not visible.' }
const listScope = { type: 'string' as const, enum: ['current', 'subtree'], description: 'current (default): this project only. subtree: the current project and its direct subprojects only.' }
const searchScope = { type: 'string' as const, enum: ['current', 'subtree'], description: 'subtree (default): the current project and its direct subprojects only. current: selected project only. A project argument narrows the window and cannot exceed it.' }
type MemoryScope = 'current' | 'subtree'
type ScopedMemoryRecord = { readonly project: string; readonly record: MemoryRecord }
type ScopedMemoryHit = { readonly project: string; readonly hit: MemoryHit }

function oneLineRecord(record: MemoryRecord, project = '.'): Record<string, unknown> {
  const { projectKey, ...memory } = record
  return { ...memory, project }
}

function oneLineHit(hit: MemoryHit, project = '.'): Record<string, unknown> { return { ...oneLineRecord(hit.record, project), score: Number(hit.score.toFixed(6)) } }

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} 必须是非空字符串。`)
  return value.trim()
}

function optionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${key} 必须是字符串。`)
  return value.trim() === '' ? undefined : value.trim()
}

function numberArg(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} 必须是数字。`)
  return Math.max(1, Math.min(100, Math.trunc(value)))
}

function kindArg(args: Record<string, unknown>, key = 'kind'): MemoryKind | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(MEMORY_KIND_VALUES as readonly string[]).includes(value)) throw new Error(`${key} 必须是 ${MEMORY_KIND_VALUES.join('、')}。`)
  return value as MemoryKind
}

function tagListArg(args: Record<string, unknown>): string[] | undefined {
  const value = args.tags
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new Error('tags 必须是字符串数组。')
  const normalized = value.map(tag => tag.trim()).filter(Boolean)
  if (normalized.includes(WORK_HISTORY_TAG)) throw new Error('work-history 只用于工作历史。')
  return normalized
}

function revisionArg(args: Record<string, unknown>): number {
  const revision = args.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw new Error('revision 必须是正整数。')
  return revision
}

function statusArg(args: Record<string, unknown>): MemoryStatus | undefined {
  if (args.status === undefined) return undefined
  if (!MEMORY_STATUSES.includes(args.status as MemoryStatus)) throw new Error('记忆状态无效。')
  return args.status as MemoryStatus
}

function scopeArg(args: Record<string, unknown>, defaultScope: MemoryScope = 'current'): MemoryScope {
  const value = args.scope
  if (value === undefined) return defaultScope
  if (value !== 'current' && value !== 'subtree') throw new Error('scope 只能是 current 或 subtree。')
  return value
}

async function resolveProjectArg(service: MemoryService, agent: unknown, args: Record<string, unknown>): Promise<string | undefined> {
  if (args.project === undefined || args.project === '.') return undefined
  return (await service.contextFor(agent, stringArg(args, 'project'))).project
}

function isInVisibleScope(project: string, base: string): boolean {
  return base === '.' || project === base
}

async function scopeTargets(service: MemoryService, agent: unknown, project: string | undefined, scope: MemoryScope): Promise<Array<{ readonly project: string; readonly store: SqliteMemoryStore }>> {
  if (scope === 'current') {
    const context = await service.findContext(agent, project)
    return context === undefined ? [] : [{ project: context.project, store: context.store }]
  }
  const accessible = await service.accessibleProjects(agent)
  const base = project ?? '.'
  const targets: Array<{ readonly project: string; readonly store: SqliteMemoryStore }> = []
  for (const entry of accessible) {
    if (!isInVisibleScope(entry.project, base)) continue
    const context = await service.findContext(agent, entry.project)
    if (context !== undefined) targets.push({ project: context.project, store: context.store })
  }
  return targets
}

async function scopedRecords(service: MemoryService, agent: unknown, args: Record<string, unknown>): Promise<ScopedMemoryRecord[]> {
  const project = await resolveProjectArg(service, agent, args)
  const scope = scopeArg(args)
  const options = searchOptions(args)
  const limit = options.limit ?? 12
  const records: ScopedMemoryRecord[] = []
  for (const target of await scopeTargets(service, agent, project, scope)) {
    for (const record of target.store.list({ ...options, limit })) records.push({ project: target.project, record })
  }
  records.sort((left, right) => right.record.updatedAt - left.record.updatedAt || left.record.id.localeCompare(right.record.id) || left.project.localeCompare(right.project))
  return records.slice(0, limit)
}

async function scopedVectorSearch(service: MemoryService, agent: unknown, args: Record<string, unknown>) {
  const query = stringArg(args, 'query')
  const project = await resolveProjectArg(service, agent, args)
  const scope = scopeArg(args, 'subtree')
  const options = searchOptions(args)
  const limit = options.limit ?? 12
  const targets = await scopeTargets(service, agent, project, scope)
  const localHits: ScopedMemoryHit[] = []
  for (const target of targets) {
    for (const hit of target.store.searchVector(query, options)) localHits.push({ project: target.project, hit })
  }
  localHits.sort((left, right) => right.hit.score - left.hit.score || right.hit.record.updatedAt - left.hit.record.updatedAt || left.hit.record.id.localeCompare(right.hit.record.id) || left.project.localeCompare(right.project))
  return { hits: localHits.slice(0, limit).map(({ project, hit }) => oneLineHit(hit, project)) }
}

async function scopedResearchSearch(
  service: MemoryService, agent: unknown, args: Record<string, unknown>,
  research: { ctx: Context; model?: OptimizerModel; signal: AbortSignal },
) {
  const query = stringArg(args, 'query')
  const project = await resolveProjectArg(service, agent, args)
  const scope = scopeArg(args, 'subtree')
  const options = searchOptions(args)
  const limit = options.limit ?? 12
  const includeHistory = args.includeHistory === true && !options.tag
  const targets = await scopeTargets(service, agent, project, scope)
  const hits: Record<string, unknown>[] = []
  const reviews = []
  for (const target of targets) {
    if (hits.length >= limit) break
    const review = await researchMemory(research.ctx, service, agent, query, {
      ...(research.model === undefined ? {} : { model: research.model }), signal: research.signal, target,
      kind: options.kind, tag: options.tag, includeHistory,
    })
    if (review.mode === 'empty') continue
    if (review.mode === 'research') {
      const sources = review.sources.slice(0, limit - hits.length)
      const refs = new Set(sources.map(source => source.ref))
      hits.push(...sources)
      reviews.push({
        project: review.project, mode: review.mode, partial: review.partial || sources.length < review.sources.length,
        findings: review.findings.filter(group => group.refs.every(ref => refs.has(ref))),
        conflicts: review.conflicts.filter(group => group.refs.every(ref => refs.has(ref))),
      })
      continue
    }
    reviews.push(review)
  }
  return reviews.length ? { hits, reviews } : { hits }
}

function searchOptions(args: Record<string, unknown>): MemoryListOptions {
  const kind = kindArg(args)
  const tag = optionalStringArg(args, 'tag')
  const status = statusArg(args)
  return {
    knowledgeOnly: tag !== WORK_HISTORY_TAG, limit: numberArg(args, 'limit') ?? 12,
    ...(kind && { kind }), ...(tag && { tag }), ...(status && { status }),
  }
}

export function registerMemoryTools(
  ctx: Context, service: MemoryService,
  onWorkHistoryWritten?: (projectKey: string, sessionId: string) => void,
  researchModel?: () => OptimizerModel | undefined,
): () => void {
  const lifetime = new AbortController()
  const definitions = [
    defineTool({
      name: MEMORY_TOOL_NAMES.projects,
      description: 'List the current project and its direct subprojects with memory counts. Use the returned relative paths as project arguments. This does not register folders.',
      parameters: {},
      output: MEMORY_OUTPUT,
      execute: async (_args, exec) => {
        return { projects: await service.accessibleProjects(exec.agent) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.write,
      description: 'Save one durable fact or decision in the project it concerns. Search first. If a claim changed, use memory_update instead.',
      parameters: {
        sentence: { type: 'string', required: true, description: "One scoped statement in the user's language. For open questions describe the gap, not a guessed answer." },
        reason: { type: 'string', required: true, description: 'Brief evidence or open question.' },
        kind: filters.kind, tags, project,
        status: { type: 'string', enum: ['active', 'needs_review'], description: 'Use needs_review for uncertainty. Default active.' },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const target = await resolveProjectArg(service, exec.agent, a)
        const content = stringArg(a, 'sentence').replace(/\s+/g, ' ')
        const status = statusArg(a) ?? 'active'
        if (status !== 'active' && status !== 'needs_review') throw new Error('新记忆只能是有效或待复核状态。')
        const requestedKind = kindArg(a) ?? 'note'
        if (requestedKind === 'work-history') throw new Error('工作历史只能通过 work_history_write 写入。')
        const record = await service.write(exec.agent, {
          kind: requestedKind, title: content, summary: '', content, tags: tagListArg(a) ?? [], status, reason: stringArg(a, 'reason'),
        }, target)
        return { status: 'saved', project: target ?? '.', memory: oneLineRecord(record, target ?? '.') } as unknown as JsonValue
      },
    }),
    defineTool({
      name: WORK_HISTORY_TOOL_NAME,
      description: 'Record actual changes made this turn to one project. Skip plans, reviews and checks that changed no files.',
      parameters: {
        content: { type: 'string', required: true, description: "The work-history text, written in the user's language." },
        project,
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const target = await resolveProjectArg(service, exec.agent, a)
        const content = normalizeWorkHistoryContent(stringArg(a, 'content'))
        const record = await service.write(exec.agent, { kind: 'work-history', title: workHistoryMemoryTitle(content), summary: content.slice(0, 160), content, tags: [WORK_HISTORY_TAG] }, target)
        onWorkHistoryWritten?.(record.projectKey, record.sourceSessionId ?? '')
        return { status: 'saved', project: target ?? '.', memory: oneLineRecord(record, target ?? '.'), message: WORK_HISTORY_SAVED_MESSAGE } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.read,
      description: 'Read a record and its evidence. Use the project and id from the same result.',
      parameters: { id: identity.id, revision: { type: 'number', description: 'Omit for current; specify a prior version to trace changes.' }, project },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const target = await resolveProjectArg(service, exec.agent, a)
        const context = await service.findContext(exec.agent, target)
        if (context === undefined) return { found: false, project: target ?? '.' } as unknown as JsonValue
        const record = a.revision === undefined ? context.store.get(id) : context.store.previousRevision(id, revisionArg(a))
        return (record ? { found: true, project: context.project, memory: oneLineRecord(record, context.project) } : { found: false, project: context.project }) as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.update,
      description: 'Correct a record in its original project. Mark uncertainty needs_review, contradictory evidence conflicted, verified claims active and obsolete claims superseded.',
      parameters: {
        ...identity,
        reason: { type: 'string', required: true, description: 'Evidence, conflict with related IDs, or replacement.' },
        sentence: { type: 'string', description: 'Full corrected statement if changed.' },
        kind: filters.kind, tags, project, status: { type: 'string', enum: [...MEMORY_STATUSES] },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const target = await resolveProjectArg(service, exec.agent, a)
        const context = await service.findContext(exec.agent, target)
        if (context === undefined) throw new Error(`项目记忆不可用：${target ?? '.'}`)
        const { store } = context
        const previous = store.get(id)
        if (previous !== undefined && isWorkHistoryRecord(previous)) throw new Error('不能将工作历史改写为当前知识。')
        const content = optionalStringArg(a, 'sentence')?.replace(/\s+/g, ' ')
        const kind = kindArg(a)
        const status = statusArg(a)
        const nextTags = tagListArg(a)
        const record = store.update(id, {
          revision: revisionArg(a), reason: stringArg(a, 'reason'),
          ...(content && { title: content, summary: '', content }), ...(kind && { kind }),
          ...(status && { status }), ...(nextTags && { tags: nextTags }),
        })
        return { project: context.project, memory: oneLineRecord(record, context.project) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.delete,
      description: 'Soft-delete a duplicate or a record the user wants removed. Flag disputed claims instead of deleting them.',
      parameters: { ...identity, project },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const target = await resolveProjectArg(service, exec.agent, a)
        const context = await service.findContext(exec.agent, target)
        if (context === undefined) throw new Error(`项目记忆不可用：${target ?? '.'}`)
        const previous = context.store.get(id)
        if (previous !== undefined && isWorkHistoryRecord(previous)) throw new Error('不能通过记忆纠错移除工作历史。')
        return { project: context.project, deleted: context.store.delete(id, revisionArg(a)) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.list,
      description: 'List memories by most recent change. Specify status=superseded for retired claims or tag=work-history for past changes.',
      parameters: { ...filters, status: { type: 'string', enum: [...MEMORY_STATUSES] }, project, scope: listScope },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const records = await scopedRecords(service, exec.agent, args as Record<string, unknown>)
        return { memories: records.map(({ project, record }) => oneLineRecord(record, project)) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.search,
      description: 'Search memory with Deep Research, separately for the current project and its direct subprojects. Set scope="current" (with project when targeting a direct subproject) to search one project, or set project and scope="subtree" to search a direct subproject. Deeper descendants are not available. Returns project-labelled hits and reviews; use memory_vector_search for local literal search.',
      parameters: {
        query: { type: 'string', required: true, description: 'Keyword, identifier or focused question. No sensitive details.' },
        includeHistory: { type: 'boolean', description: 'Also search past changes. An explicit tag takes precedence.' },
        ...filters, project, scope: searchScope,
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const model = researchModel?.()
        const signal = exec.signal ? AbortSignal.any([lifetime.signal, exec.signal]) : lifetime.signal
        return await scopedResearchSearch(service, exec.agent, a, { ctx, ...(model === undefined ? {} : { model }), signal }) as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.vectorSearch,
      description: 'Find similar wording locally in the current project and its direct subprojects by default. Set scope="current" (with project when targeting a direct subproject) to search one project, or set project and scope="subtree" to search a direct subproject. Deeper descendants are not available. Scores reflect spelling, not meaning or reliability.',
      parameters: { query: { type: 'string', required: true }, ...filters, project, scope: searchScope },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        return await scopedVectorSearch(service, exec.agent, a) as unknown as JsonValue
      },
    }),
  ]
  const disposeTools = includeMemoryModeTools(ctx, definitions)
  return () => {
    lifetime.abort()
    disposeTools()
  }
}
