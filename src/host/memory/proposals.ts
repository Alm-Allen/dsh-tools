import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { z as zod } from 'zod'
import { isSameOriginMutation } from '../same-origin.ts'
import { readRequestJsonObject, sendJson } from '../route-http.ts'
import { JsonPreferencesStore } from '../advisor/json-preferences.ts'
import { memoryProposalPath } from './project-root.ts'
import {
  MEMORY_KIND_VALUES, MEMORY_PROPOSAL_OPTIONS, MEMORY_PROPOSAL_PATH, MEMORY_PROPOSAL_QUESTION,
  WORK_HISTORY_PROPOSAL_QUESTION,
  type MemoryKindDto, type MemoryProposalAction, type MemoryProposalDto, type MemoryProposalListDto, type MemoryProposalOutcome,
  type WorkHistoryProposalDto,
} from '../../shared/memory-contracts.ts'
import type { MemoryService } from './service.ts'

export const MEMORY_RESULT_SOURCE_KIND = 'dsh-tools-memory-result'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-tools-memory-result': { readonly kind: 'dsh-tools-memory-result' } & ContextFormed
  }
}

interface MemoryProposalRecord {
  id: string
  sessionId: string
  projectKey: string
  sentence: string
  kind: MemoryKindDto
  tags: string[]
  createdAt: number
}

interface WorkHistoryProposalRecord {
  id: string
  sessionId: string
  projectKey: string
  content: string
  turn?: number
  createdAt: number
}

interface MemoryFeedbackRecord {
  id: string
  sessionId: string
  text: string
  createdAt: number
}

interface MemoryProposalDocument { proposals: MemoryProposalRecord[]; workHistoryProposals: WorkHistoryProposalRecord[]; feedback: MemoryFeedbackRecord[] }

const PROPOSAL_SCHEMA = zod.object({
  id: zod.string(), sessionId: zod.string(), projectKey: zod.string(), sentence: zod.string(),
  kind: zod.enum(MEMORY_KIND_VALUES as [MemoryKindDto, ...MemoryKindDto[]]), tags: zod.array(zod.string()), createdAt: zod.number(),
})
const WORK_HISTORY_PROPOSAL_SCHEMA = zod.object({
  id: zod.string(), sessionId: zod.string(), projectKey: zod.string(), content: zod.string(), turn: zod.number().optional(), createdAt: zod.number(),
})
const FEEDBACK_SCHEMA = zod.object({ id: zod.string(), sessionId: zod.string(), text: zod.string(), createdAt: zod.number() })
const DOCUMENT_SCHEMA = zod.object({ proposals: zod.array(PROPOSAL_SCHEMA).default([]), workHistoryProposals: zod.array(WORK_HISTORY_PROPOSAL_SCHEMA).default([]), feedback: zod.array(FEEDBACK_SCHEMA).default([]) })
const validateDocument = ((input: unknown) => DOCUMENT_SCHEMA.parse(input) as MemoryProposalDocument) as (input: unknown) => MemoryProposalDocument

interface ProposalAgent { inject?(message: unknown): void }
interface ProposalAgents { get?(id: string): ProposalAgent | undefined }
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

export function normalizeWorkHistoryContent(value: string): string {
  const content = value.replace(/\r\n?/g, '\n').trim()
  if (content === '') throw new MemoryProposalError('工作历史内容不能为空。')
  return content
}

function latestTurnNumber(agentInput: unknown): number | undefined {
  const session = (agentInput as { session?: { snapshotEvents?: () => readonly unknown[] } } | undefined)?.session
  const events = session?.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index] as { type?: unknown; data?: { turn?: unknown } } | undefined
    if (event?.type === 'turn/start' && typeof event.data?.turn === 'number') return event.data.turn
  }
  return undefined
}

function feedbackText(outcome: Exclude<MemoryProposalOutcome, 'dismissed'>, sentence: string, original: string): string {
  if (outcome === 'rejected') return `项目记忆确认：用户拒绝保存这条记忆：「${original}」。`
  if (outcome === 'edited') return `项目记忆确认：用户编辑并已保存这条记忆：「${sentence}」（原建议：「${original}」）。`
  return `项目记忆确认：用户同意并已保存这条记忆：「${sentence}」。`
}

function workHistoryFeedbackText(outcome: Exclude<MemoryProposalOutcome, 'dismissed'>, content: string, original: string): string {
  if (outcome === 'rejected') return `工作历史确认：用户拒绝保存这条工作历史：「${original}」。`
  if (outcome === 'edited') return `工作历史确认：用户编辑并已保存这条工作历史：「${content}」（原建议：「${original}」）。`
  return `工作历史确认：用户同意并已保存这条工作历史：「${content}」。`
}

/**
 * Memory writes pass through this gateway: a proposal is shown in the bell and only
 * reaches SQLite after the user accepts it. The outcome is queued as runtime context
 * through agent.inject(), which never wakes an idle session.
 */
export class MemoryProposalService {
  private readonly store: JsonPreferencesStore<MemoryProposalDocument>
  private readonly deciding = new Set<string>()
  private flushing = false

  constructor(private readonly ctx: Context, private readonly service: MemoryService, filePath: string = memoryProposalPath(), private readonly now: () => number = Date.now) {
    this.store = new JsonPreferencesStore(validateDocument, filePath)
  }

  private dto(record: MemoryProposalRecord): MemoryProposalDto {
    return { id: record.id, sessionId: record.sessionId, sentence: record.sentence, kind: record.kind, tags: [...record.tags], createdAt: record.createdAt, question: MEMORY_PROPOSAL_QUESTION, options: MEMORY_PROPOSAL_OPTIONS }
  }

  private workHistoryDto(record: WorkHistoryProposalRecord): WorkHistoryProposalDto {
    return { id: record.id, sessionId: record.sessionId, content: record.content, createdAt: record.createdAt, question: WORK_HISTORY_PROPOSAL_QUESTION, options: MEMORY_PROPOSAL_OPTIONS }
  }

  async listProposals(): Promise<MemoryProposalListDto> {
    await this.store.hydrate()
    const proposals = [...this.store.get().proposals].sort((left, right) => left.createdAt - right.createdAt)
    const workHistoryProposals = [...this.store.get().workHistoryProposals].sort((left, right) => left.createdAt - right.createdAt)
    return { proposals: proposals.map(record => this.dto(record)), workHistoryProposals: workHistoryProposals.map(record => this.workHistoryDto(record)) }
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

  async submitWorkHistory(agentInput: unknown, input: { content: string }): Promise<WorkHistoryProposalDto> {
    const context = await this.service.contextFor(agentInput)
    const sessionId = String((agentInput as { session?: ProposalSession } | undefined)?.session?.id ?? '')
    if (sessionId === '') throw new MemoryProposalError('无法确定当前会话，不能提交工作历史提案。')
    const turn = latestTurnNumber(agentInput)
    const record: WorkHistoryProposalRecord = {
      id: randomUUID(), sessionId, projectKey: context.projectKey,
      content: normalizeWorkHistoryContent(input.content), ...(turn === undefined ? {} : { turn }), createdAt: this.now(),
    }
    await this.store.hydrate()
    const current = this.store.get()
    await this.store.update({ ...current, workHistoryProposals: [...current.workHistoryProposals, record] })
    return this.workHistoryDto(record)
  }

  private tryDeliver(feedback: MemoryFeedbackRecord): boolean {
    const agents = this.ctx.get('agents') as ProposalAgents | undefined
    const agent = agents?.get?.(feedback.sessionId)
    if (agent === undefined || typeof agent.inject !== 'function') return false
    try {
      agent.inject(createUserMessage({
        content: [{ type: 'text', text: feedback.text }],
        source: { kind: MEMORY_RESULT_SOURCE_KIND, form: 'notice', summary: '项目记忆确认结果' },
      }))
      return true
    } catch { return false }
  }

  /** Deliver queued results without waking the session. agent.inject() keeps them pending until the next step or user message. */
  async flushFeedback(): Promise<void> {
    if (this.flushing) return
    this.flushing = true
    try {
      await this.store.hydrate()
      const current = this.store.get()
      if (current.feedback.length === 0) return
      const remaining = current.feedback.filter(feedback => !this.tryDeliver(feedback))
      if (remaining.length !== current.feedback.length) await this.store.update({ ...current, feedback: remaining })
    } finally { this.flushing = false }
  }

  async decide(id: string, action: MemoryProposalAction, editedSentence?: string): Promise<MemoryProposalOutcome> {
    if (this.deciding.has(id)) throw new Error('该记忆提案正在处理中。')
    this.deciding.add(id)
    try {
      await this.store.hydrate()
      const current = this.store.get()
      if (action !== 'accept' && action !== 'skip' && action !== 'dismiss') throw new MemoryProposalError('无效的记忆确认动作。')
      const memoryProposal = current.proposals.find(item => item.id === id)
      const workHistoryProposal = current.workHistoryProposals.find(item => item.id === id)
      if (memoryProposal === undefined && workHistoryProposal === undefined) {
        if (action === 'dismiss') return 'dismissed'
        throw new MemoryProposalNotFoundError()
      }
      if (action === 'dismiss') {
        await this.store.update({ ...current,
          proposals: current.proposals.filter(item => item.id !== id),
          workHistoryProposals: current.workHistoryProposals.filter(item => item.id !== id) })
        return 'dismissed'
      }
      let outcome: Exclude<MemoryProposalOutcome, 'dismissed'> = 'rejected'
      let feedback: MemoryFeedbackRecord
      if (memoryProposal !== undefined) {
        let finalSentence = memoryProposal.sentence
        if (action === 'accept') {
          if (editedSentence !== undefined) finalSentence = normalizeMemorySentence(editedSentence)
          outcome = finalSentence === memoryProposal.sentence ? 'accepted' : 'edited'
          const store = this.service.getStore(memoryProposal.projectKey)
          if (store.get(memoryProposal.id) === undefined) {
            store.write({ id: memoryProposal.id, kind: memoryProposal.kind, title: finalSentence, summary: '', content: finalSentence, tags: memoryProposal.tags, sourceSessionId: memoryProposal.sessionId })
          }
        }
        feedback = { id: randomUUID(), sessionId: memoryProposal.sessionId, text: feedbackText(outcome, finalSentence, memoryProposal.sentence), createdAt: this.now() }
      } else {
        const workHistory = workHistoryProposal!
        let finalContent = workHistory.content
        if (action === 'accept') {
          if (editedSentence !== undefined) finalContent = normalizeWorkHistoryContent(editedSentence)
          outcome = finalContent === workHistory.content ? 'accepted' : 'edited'
          const store = this.service.getStore(workHistory.projectKey)
          if (store.getWorkHistory(workHistory.id) === undefined) {
            store.writeWorkHistory({ id: workHistory.id, content: finalContent, sourceSessionId: workHistory.sessionId, ...(workHistory.turn === undefined ? {} : { turn: workHistory.turn }) })
          }
        }
        feedback = { id: randomUUID(), sessionId: workHistory.sessionId, text: workHistoryFeedbackText(outcome, finalContent, workHistory.content), createdAt: this.now() }
      }
      await this.store.update({ ...current,
        proposals: current.proposals.filter(item => item.id !== id),
        workHistoryProposals: current.workHistoryProposals.filter(item => item.id !== id),
        feedback: [...current.feedback, feedback] })
      await this.flushFeedback()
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
