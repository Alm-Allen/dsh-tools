import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import { isSameOriginMutation } from '../same-origin.ts'
import { readRequestJsonObject, sendJson } from '../route-http.ts'
import { JsonPreferencesStore } from '../advisor/json-preferences.ts'
import { memoryProposalPath } from './project-root.ts'
import {
  MEMORY_KIND_VALUES, MEMORY_PROPOSAL_OPTIONS, MEMORY_PROPOSAL_PATH, MEMORY_PROPOSAL_QUESTION,
  type MemoryKindDto, type MemoryProposalAction, type MemoryProposalDto, type MemoryProposalListDto, type MemoryProposalOutcome,
} from '../../shared/memory-contracts.ts'
import type { MemoryService } from './service.ts'

interface MemoryProposalRecord {
  id: string
  sessionId: string
  projectKey: string
  sentence: string
  kind: MemoryKindDto
  tags: string[]
  createdAt: number
}

interface MemoryProposalDocument { proposals: MemoryProposalRecord[] }

const PROPOSAL_SCHEMA = zod.object({
  id: zod.string(), sessionId: zod.string(), projectKey: zod.string(), sentence: zod.string(),
  kind: zod.enum(MEMORY_KIND_VALUES as [MemoryKindDto, ...MemoryKindDto[]]), tags: zod.array(zod.string()), createdAt: zod.number(),
})
const DOCUMENT_SCHEMA = zod.object({ proposals: zod.array(PROPOSAL_SCHEMA).default([]) })
const validateDocument = ((input: unknown) => DOCUMENT_SCHEMA.parse(input) as MemoryProposalDocument) as (input: unknown) => MemoryProposalDocument

interface ProposalSession { id?: unknown }

export class MemoryProposalError extends Error {}
export class MemoryProposalNotFoundError extends Error {
  constructor(message = '该记忆提案已失效。') { super(message); this.name = 'MemoryProposalNotFoundError' }
}

export function normalizeMemorySentence(value: string): string {
  const sentence = value.replace(/\s+/g, ' ').trim()
  if (sentence === '') throw new MemoryProposalError('记忆内容不能为空。')
  return sentence
}

/**
 * Memory writes pass through this gateway: a proposal is shown in the bell and only
 * reaches SQLite after the user accepts it.
 */
export class MemoryProposalService {
  private readonly store: JsonPreferencesStore<MemoryProposalDocument>
  private readonly deciding = new Set<string>()

  constructor(private readonly service: MemoryService, filePath: string = memoryProposalPath(), private readonly now: () => number = Date.now) {
    this.store = new JsonPreferencesStore(validateDocument, filePath)
  }

  private dto(record: MemoryProposalRecord): MemoryProposalDto {
    return { id: record.id, sessionId: record.sessionId, sentence: record.sentence, kind: record.kind, tags: [...record.tags], createdAt: record.createdAt, question: MEMORY_PROPOSAL_QUESTION, options: MEMORY_PROPOSAL_OPTIONS }
  }

  async listProposals(): Promise<MemoryProposalListDto> {
    await this.store.hydrate()
    const proposals = [...this.store.get().proposals].sort((left, right) => left.createdAt - right.createdAt)
    return { proposals: proposals.map(record => this.dto(record)) }
  }

  async submit(agentInput: unknown, input: { sentence: string; kind?: MemoryKindDto; tags?: readonly string[] }): Promise<MemoryProposalDto> {
    const context = await this.service.contextFor(agentInput)
    const sessionId = String((agentInput as { session?: ProposalSession } | undefined)?.session?.id ?? '')
    if (sessionId === '') throw new MemoryProposalError('无法确定当前会话，不能提交记忆提案。')
    const record: MemoryProposalRecord = {
      id: randomUUID(), sessionId, projectKey: context.projectKey,
      sentence: normalizeMemorySentence(input.sentence), kind: input.kind ?? 'note',
      tags: [...new Set((input.tags ?? []).map(tag => tag.trim()).filter(Boolean))], createdAt: this.now(),
    }
    await this.store.hydrate()
    const current = this.store.get()
    await this.store.update({ ...current, proposals: [...current.proposals, record] })
    return this.dto(record)
  }

  async decide(id: string, action: MemoryProposalAction, editedSentence?: string): Promise<MemoryProposalOutcome> {
    if (this.deciding.has(id)) throw new Error('该记忆提案正在处理中。')
    this.deciding.add(id)
    try {
      await this.store.hydrate()
      const current = this.store.get()
      if (action !== 'accept' && action !== 'skip' && action !== 'dismiss') throw new MemoryProposalError('无效的记忆确认动作。')
      const memoryProposal = current.proposals.find(item => item.id === id)
      if (memoryProposal === undefined) {
        if (action === 'dismiss') return 'dismissed'
        throw new MemoryProposalNotFoundError()
      }
      if (action === 'dismiss') {
        await this.store.update({ ...current, proposals: current.proposals.filter(item => item.id !== id) })
        return 'dismissed'
      }
      let outcome: Exclude<MemoryProposalOutcome, 'dismissed'> = 'rejected'
      let finalSentence = memoryProposal.sentence
      if (action === 'accept') {
        if (editedSentence !== undefined) finalSentence = normalizeMemorySentence(editedSentence)
        outcome = finalSentence === memoryProposal.sentence ? 'accepted' : 'edited'
        const store = this.service.getStore(memoryProposal.projectKey)
        if (store.get(memoryProposal.id) === undefined) {
          store.write({ id: memoryProposal.id, kind: memoryProposal.kind, title: finalSentence, summary: '', content: finalSentence, tags: memoryProposal.tags, sourceSessionId: memoryProposal.sessionId })
        }
      }
      await this.store.update({ ...current, proposals: current.proposals.filter(item => item.id !== id) })
      return outcome
    } finally { this.deciding.delete(id) }
  }
}

export function registerMemoryProposalRoute(ctx: Context, proposals: MemoryProposalService): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== MEMORY_PROPOSAL_PATH) { sendJson(response, 404, { ok: false, error: 'Not Found' }); return }
    if (request.method === 'GET') { sendJson(response, 200, { ok: true, value: await proposals.listProposals() }); return }
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'Method Not Allowed' }); return }
    if (!isSameOriginMutation(request)) { sendJson(response, 403, { ok: false, error: 'Cross-origin request rejected.' }); return }
    let body: Record<string, unknown>
    try { body = await readRequestJsonObject(request) } catch { sendJson(response, 400, { ok: false, error: 'Malformed JSON request.' }); return }
    const id = typeof body.id === 'string' ? body.id : ''
    const action = body.action
    const sentence = body.sentence
    if (id === '' || (action !== 'accept' && action !== 'skip' && action !== 'dismiss') || (sentence !== undefined && typeof sentence !== 'string')) {
      sendJson(response, 400, { ok: false, error: 'id、action 或 sentence 无效。' }); return
    }
    try {
      const outcome = await proposals.decide(id, action, sentence as string | undefined)
      sendJson(response, 200, { ok: true, value: { id, action, outcome } })
    } catch (error) {
      sendJson(response, error instanceof MemoryProposalNotFoundError ? 404 : error instanceof MemoryProposalError ? 400 : 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return ctx.webServer.register({ kind: 'exact', path: MEMORY_PROPOSAL_PATH, handler })
}