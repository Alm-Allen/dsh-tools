import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MemoryHit, MemoryKind, MemoryRecord } from './store.ts'
import type { MemoryService } from './service.ts'
import type { MemoryProposalService } from './proposals.ts'
import { MEMORY_KIND_VALUES, MEMORY_PROPOSAL_PENDING_MESSAGE, MEMORY_SENTENCE_GUIDELINE, WORK_HISTORY_SAVED_MESSAGE, WORK_HISTORY_TAG, WORK_HISTORY_TOOL_NAME } from '../../shared/memory-contracts.ts'
import { normalizeWorkHistoryContent, workHistoryMemoryTitle } from './work-history.ts'

const MEMORY_WRITE_DESCRIPTION = [
  'Leave a note for your future self, who will not have this conversation in context.',
  '',
  "When you learn something about this project that will still be useful later, call memory_write proactively to submit a memory proposal; do not wait for the user to ask you to remember it. Worth remembering: the user's long-lived preferences, habits, and constraints; things the user has repeatedly corrected you on; confirmed project decisions and conventions; verified root causes and reliable practices. Ask yourself: could reading this spare your future self a question or prevent a mistake? Do not record temporary task details, guesses, secrets or credentials, verbatim transcripts, raw tool output, or facts that are obvious from the code or documentation.",
  '',
  'When the user is vague or only stating a wish, first work out what they actually want, then turn it into a concrete, checkable statement; do not copy their wording verbatim or widen their request. A one-off request is not a long-term preference: record it as one only when the user explicitly says it applies from now on or corrects you repeatedly. If unsure, state the conditions in which it applies, or leave it out.',
  '',
  'Before writing, search relevant memories with memory_search or memory_list. If a record on the same topic exists, read it with memory_read first: use memory_update to add to or correct it, and memory_delete when it is no longer valid. When statements conflict, take the latest explicit one as authoritative and update the old record; do not leave two contradictory memories.',
  '',
  'This tool only submits a proposal for the user to confirm; it does not save the memory directly. The user may accept, edit, or reject it. Continue working after submitting: do not wait for the result, ask about it, or check whether it was accepted or saved, and do not assume the memory was saved.',
].join('\n')

export const MEMORY_TOOL_NAMES = {
  write: 'memory_write', read: 'memory_read', update: 'memory_update', delete: 'memory_delete',
  list: 'memory_list', search: 'memory_search', vectorSearch: 'memory_vector_search',
} as const

function jsonOutput(render: (value: unknown) => string) {
  return {
    schema: { type: 'json' } as const,
    render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: render(value) }],
  }
}

const MEMORY_OUTPUT = jsonOutput(value => JSON.stringify(value))

function oneLineRecord(record: MemoryRecord): Record<string, unknown> {
  return { id: record.id, kind: record.kind, title: record.title, summary: record.summary, content: record.content, tags: record.tags, ...(record.sourceSessionId === undefined ? {} : { sourceSessionId: record.sourceSessionId }), createdAt: record.createdAt, updatedAt: record.updatedAt }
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
  return value as string[]
}

export function registerMemoryTools(ctx: Context, service: MemoryService, proposals: MemoryProposalService, onWorkHistoryWritten?: (projectKey: string, sessionId: string) => void): () => void {
  const definitions = [
    defineTool({
      name: MEMORY_TOOL_NAMES.write,
      description: MEMORY_WRITE_DESCRIPTION + '\n\n' + MEMORY_SENTENCE_GUIDELINE,
      parameters: {
        sentence: { type: 'string', required: true, description: `The memory text, written in the user's language. Submitting does not guarantee acceptance: the user may accept, edit, or reject it. Do not follow up on the outcome. ${MEMORY_SENTENCE_GUIDELINE}` },
        kind: { type: 'string', enum: [...MEMORY_KIND_VALUES], description: 'Optional memory type.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional tags.' },
      },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => {
        const a = args as Record<string, unknown>
        const proposal = await proposals.submit(exec.agent, { sentence: stringArg(a, 'sentence'), ...(kindArg(a) === undefined ? {} : { kind: kindArg(a)! }), ...(tagListArg(a) === undefined ? {} : { tags: tagListArg(a)! }) })
        return { status: 'awaiting_user_confirmation', proposalId: proposal.id, message: MEMORY_PROPOSAL_PENDING_MESSAGE } as unknown as JsonValue
      },
    }),
    defineTool({
      name: WORK_HISTORY_TOOL_NAME,
      description: 'Save a work-history entry for the current project. The entry is written immediately without asking the user for confirmation.',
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
      description: 'Read one project memory record by id.',
      parameters: { id: { type: 'string', required: true, description: 'Memory id.' } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => { const record = await service.get(exec.agent, stringArg(args as Record<string, unknown>, 'id')); return (record === undefined ? { found: false } : { found: true, memory: oneLineRecord(record) }) as unknown as JsonValue },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.update,
      description: 'Update one existing project memory record. Only change fields that need correction.',
      parameters: { id: { type: 'string', required: true }, kind: { type: 'string', enum: [...MEMORY_KIND_VALUES] }, title: { type: 'string' }, summary: { type: 'string' }, content: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => { const a = args as Record<string, unknown>; const record = await service.update(exec.agent, stringArg(a, 'id'), { ...(kindArg(a) === undefined ? {} : { kind: kindArg(a) }), ...(optionalStringArg(a, 'title') === undefined ? {} : { title: optionalStringArg(a, 'title') }), ...(a.summary === undefined ? {} : { summary: String(a.summary) }), ...(optionalStringArg(a, 'content') === undefined ? {} : { content: optionalStringArg(a, 'content') }), ...(tagListArg(a) === undefined ? {} : { tags: tagListArg(a) }) }); return { memory: oneLineRecord(record) } as unknown as JsonValue },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.delete,
      description: 'Soft-delete one project memory record by id.',
      parameters: { id: { type: 'string', required: true } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => ({ deleted: await service.delete(exec.agent, stringArg(args as Record<string, unknown>, 'id')) }) as unknown as JsonValue,
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.list,
      description: 'List structured project memories, optionally filtered by kind or tag.',
      parameters: { kind: { type: 'string', enum: [...MEMORY_KIND_VALUES] }, tag: { type: 'string' }, limit: { type: 'number' } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => { const a = args as Record<string, unknown>; const records = await service.list(exec.agent, { ...(kindArg(a) === undefined ? {} : { kind: kindArg(a) }), ...(optionalStringArg(a, 'tag') === undefined ? {} : { tag: optionalStringArg(a, 'tag') }), ...(numberArg(a, 'limit') === undefined ? {} : { limit: numberArg(a, 'limit') }) }); return { memories: records.map(oneLineRecord) } as unknown as JsonValue },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.search,
      description: 'Full-text search of project memories using SQLite FTS5. Returns ranked hits with ids and summaries.',
      parameters: { query: { type: 'string', required: true }, kind: { type: 'string', enum: [...MEMORY_KIND_VALUES] }, tag: { type: 'string' }, limit: { type: 'number' } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => { const a = args as Record<string, unknown>; const hits = await service.searchFullText(exec.agent, stringArg(a, 'query'), { ...(kindArg(a) === undefined ? {} : { kind: kindArg(a) }), ...(optionalStringArg(a, 'tag') === undefined ? {} : { tag: optionalStringArg(a, 'tag') }), ...(numberArg(a, 'limit') === undefined ? {} : { limit: numberArg(a, 'limit') }) }); return { hits: hits.map(oneLineHit) } as unknown as JsonValue },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES.vectorSearch,
      description: 'Vector similarity search over project memory embeddings using sqlite-vec cosine distance. Returns ranked hits.',
      parameters: { query: { type: 'string', required: true }, kind: { type: 'string', enum: [...MEMORY_KIND_VALUES] }, tag: { type: 'string' }, limit: { type: 'number' } },
      output: MEMORY_OUTPUT,
      execute: async (args, exec) => { const a = args as Record<string, unknown>; const hits = await service.searchVector(exec.agent, stringArg(a, 'query'), { ...(kindArg(a) === undefined ? {} : { kind: kindArg(a) }), ...(optionalStringArg(a, 'tag') === undefined ? {} : { tag: optionalStringArg(a, 'tag') }), ...(numberArg(a, 'limit') === undefined ? {} : { limit: numberArg(a, 'limit') }) }); return { hits: hits.map(oneLineHit) } as unknown as JsonValue },
    }),
  ]
  const disposers = definitions.map(tool => ctx.tools.register(tool))
  return () => { for (const dispose of disposers.splice(0)) dispose() }
}
