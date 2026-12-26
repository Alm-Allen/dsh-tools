import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { MEMORY_KIND_VALUES, MEMORY_STATUSES, WORK_HISTORY_SAVED_MESSAGE, WORK_HISTORY_TAG, WORK_HISTORY_TOOL_NAME, type MemoryStatus } from '../../shared/memory-contracts.ts'
import { researchMemory } from './memory-research.ts'
import type { MemoryService } from './service.ts'
import type { MemoryHit, MemoryKind, MemoryListOptions, MemoryRecord } from './store.ts'
import { normalizeWorkHistoryContent, workHistoryMemoryTitle } from './work-history.ts'

export const MEMORY_TOOL_NAMES = {
  write: 'memory_write', read: 'memory_read', update: 'memory_update', delete: 'memory_delete',
  list: 'memory_list', search: 'memory_search', vectorSearch: 'memory_vector_search',
  research: 'memory_research',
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
  limit: { type: 'number' as const },
}
const identity = {
  id: { type: 'string' as const, required: true },
  revision: { type: 'number' as const, required: true, description: 'Current revision; re-read on mismatch.' },
} as const
const tags = { type: 'array' as const, items: { type: 'string' as const }, description: 'Reuse project tags. Never add work-history.' }

function oneLineRecord(record: MemoryRecord): Record<string, unknown> {
  const { projectKey, ...memory } = record
  return memory
}

function oneLineHit(hit: MemoryHit): Record<string, unknown> { return { ...oneLineRecord(hit.record), score: Number(hit.score.toFixed(6)) } }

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
      name: MEMORY_TOOL_NAMES.research,
      description: 'Deep Research: the configured model groups project memories by meaning, cites sources and flags contradictions without rewriting them. Local fallback returns candidates only.',
      parameters: {
        query: { type: 'string', required: true, description: 'One focused question. No sensitive details.' },
        includeHistory: { type: 'boolean', description: 'Trace past changes.' },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const signal = exec.signal ? AbortSignal.any([lifetime.signal, exec.signal]) : lifetime.signal
        return await researchMemory(ctx, service, exec.agent, stringArg(a, 'query'), a.includeHistory === true, signal, researchModel?.()) as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.write,
      description: 'Save new project knowledge immediately. Revise existing claims instead. Exact repeats return the original record.',
      parameters: {
        sentence: { type: 'string', required: true, description: "One scoped statement in the user's language. For open questions describe the gap, not a guessed answer." },
        reason: { type: 'string', required: true, description: 'Brief evidence or open question.' },
        kind: filters.kind, tags,
        status: { type: 'string', enum: ['active', 'needs_review'], description: 'Use needs_review for uncertainty. Default active.' },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const content = stringArg(a, 'sentence').replace(/\s+/g, ' ')
        const status = statusArg(a) ?? 'active'
        if (status !== 'active' && status !== 'needs_review') throw new Error('新记忆只能是有效或待复核状态。')
        const record = await service.write(exec.agent, {
          kind: kindArg(a) ?? 'note', title: content, summary: '', content, tags: tagListArg(a) ?? [], status, reason: stringArg(a, 'reason'),
        })
        return { status: 'saved', memory: oneLineRecord(record) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: WORK_HISTORY_TOOL_NAME,
      description: 'Log this turn’s project changes, not standing rules.',
      parameters: {
        content: { type: 'string', required: true, description: "The work-history text, written in the user's language." },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const content = normalizeWorkHistoryContent(stringArg(args as Record<string, unknown>, 'content'))
        const record = await service.write(exec.agent, { kind: 'note', title: workHistoryMemoryTitle(content), summary: content.slice(0, 160), content, tags: [WORK_HISTORY_TAG] })
        onWorkHistoryWritten?.(record.projectKey, record.sourceSessionId ?? '')
        return { status: 'saved', memory: oneLineRecord(record), message: WORK_HISTORY_SAVED_MESSAGE } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.read,
      description: 'Read a full record and its evidence.',
      parameters: { id: identity.id, revision: { type: 'number', description: 'Omit for current; specify a prior version to trace changes.' } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const { store } = await service.contextFor(exec.agent)
        const record = a.revision === undefined ? store.get(id) : store.previousRevision(id, revisionArg(a))
        return (record ? { found: true, memory: oneLineRecord(record) } : { found: false }) as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.update,
      description: 'Revise in place. Flag doubts as needs_review and contradictions as conflicted. Restore active after verification. Retire obsolete rules as superseded.',
      parameters: {
        ...identity,
        reason: { type: 'string', required: true, description: 'Evidence, conflict with related IDs, or replacement.' },
        sentence: { type: 'string', description: 'Full corrected statement if changed.' },
        kind: filters.kind, tags, status: { type: 'string', enum: [...MEMORY_STATUSES] },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const { store } = await service.contextFor(exec.agent)
        if (store.get(id)?.tags.includes(WORK_HISTORY_TAG)) throw new Error('不能将工作历史改写为当前知识。')
        const content = optionalStringArg(a, 'sentence')?.replace(/\s+/g, ' ')
        const kind = kindArg(a)
        const status = statusArg(a)
        const nextTags = tagListArg(a)
        const record = store.update(id, {
          revision: revisionArg(a), reason: stringArg(a, 'reason'),
          ...(content && { title: content, summary: '', content }), ...(kind && { kind }),
          ...(status && { status }), ...(nextTags && { tags: nextTags }),
        })
        return { memory: oneLineRecord(record) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.delete,
      description: 'Soft-delete duplicates or explicitly unwanted knowledge, not unresolved claims.',
      parameters: identity,
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const id = stringArg(a, 'id')
        const { store } = await service.contextFor(exec.agent)
        if (store.get(id)?.tags.includes(WORK_HISTORY_TAG)) throw new Error('不能通过记忆纠错移除工作历史。')
        return { deleted: store.delete(id, revisionArg(a)) }
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.list,
      description: 'Browse knowledge. Request superseded explicitly for retired rules.',
      parameters: { ...filters, status: { type: 'string', enum: [...MEMORY_STATUSES] } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const records = await service.list(exec.agent, searchOptions(a))
        return { memories: records.map(oneLineRecord) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.search,
      description: 'Look up project terms or identifiers locally.',
      parameters: { query: { type: 'string', required: true }, ...filters },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const hits = await service.searchFullText(exec.agent, stringArg(a, 'query'), searchOptions(a))
        return { hits: hits.map(oneLineHit) } as unknown as JsonValue
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.vectorSearch,
      description: 'Find similar text fragments locally. Scores measure spelling, not meaning or truth.',
      parameters: { query: { type: 'string', required: true }, ...filters },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const hits = await service.searchVector(exec.agent, stringArg(a, 'query'), searchOptions(a))
        return { hits: hits.map(oneLineHit) } as unknown as JsonValue
      },
    }),
  ]
  const disposers = definitions.map(tool => ctx.tools.register(tool))
  return () => {
    lifetime.abort()
    for (const dispose of disposers.splice(0)) dispose()
  }
}
