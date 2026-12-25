import { MEMORY_PROPOSAL_PATH, type MemoryProposalAction, type MemoryProposalDto, type WorkHistoryProposalDto } from '../../shared/memory-contracts.ts'
import type { NotificationCenter, NotificationRecord } from '../notifications/center.ts'
import type { NotificationLocaleKey } from '../notifications/locales.ts'
import type { QuestionReplyDraft } from '../notifications/question-replies.ts'

const fallbackText: Record<string, string> = {
  memoryProposalTitle: '项目记忆', memoryProposalHeader: '项目记忆', memoryProposalOrigin: '当前会话',
  memoryProposalQuestion: '要记录这条记忆吗？', memoryProposalDetail: '可以直接修改这句话，确认后保存。',
  memoryProposalAccept: '确认', memoryProposalSkip: '拒绝',
  memoryProposalAcceptDescription: '确认并保存这条记忆。', memoryProposalSkipDescription: '不保存这条记忆。',
  memoryProposalEditPlaceholder: '修改记忆内容…',
  workHistoryProposalTitle: '工作历史', workHistoryProposalHeader: '工作历史', workHistoryProposalOrigin: '当前会话',
  workHistoryProposalQuestion: '要记录这条工作历史吗？', workHistoryProposalDetail: '可以直接修改这段工作历史，确认后保存。',
  workHistoryProposalAccept: '确认', workHistoryProposalSkip: '拒绝',
  workHistoryProposalAcceptDescription: '确认并保存这条工作历史。', workHistoryProposalSkipDescription: '不保存这条工作历史。',
  workHistoryProposalEditPlaceholder: '修改工作历史内容…',
}

export interface MemoryProposalReply { readonly action: MemoryProposalAction; readonly sentence?: string }

export function memoryProposalRecord(proposal: MemoryProposalDto, t: (key: NotificationLocaleKey) => string = key => fallbackText[key] ?? key): NotificationRecord {
  return {
    id: `memory-proposal:${proposal.id}`,
    source: 'memory-proposal',
    title: t('memoryProposalTitle'),
    message: t('memoryProposalOrigin'),
    createdAt: proposal.createdAt,
    bubble: {
      question: {
        sessionId: proposal.sessionId,
        key: proposal.id,
        questions: [{
          id: 'memory-proposal', header: t('memoryProposalHeader'), question: t('memoryProposalQuestion'),
          detail: t('memoryProposalDetail'), draft: proposal.sentence,
          options: proposal.options.map(option => ({ label: t(option.value === 'accept' ? 'memoryProposalAccept' : 'memoryProposalSkip'), description: t(option.value === 'accept' ? 'memoryProposalAcceptDescription' : 'memoryProposalSkipDescription') })),
        }],
      },
    },
  }
}

export function isMemoryProposalRecord(record: Pick<NotificationRecord, 'source'>): boolean {
  return record.source === 'memory-proposal' || record.source === 'work-history-proposal'
}

export function workHistoryProposalRecord(proposal: WorkHistoryProposalDto, t: (key: NotificationLocaleKey) => string = key => fallbackText[key] ?? key): NotificationRecord {
  return {
    id: `work-history-proposal:${proposal.id}`,
    source: 'work-history-proposal',
    title: t('workHistoryProposalTitle'),
    message: t('workHistoryProposalOrigin'),
    createdAt: proposal.createdAt,
    bubble: {
      question: {
        sessionId: proposal.sessionId,
        key: proposal.id,
        questions: [{
          id: 'work-history-proposal', header: t('workHistoryProposalHeader'), question: t('workHistoryProposalQuestion'),
          detail: t('workHistoryProposalDetail'), draft: proposal.content,
          options: proposal.options.map(option => ({ label: t(option.value === 'accept' ? 'workHistoryProposalAccept' : 'workHistoryProposalSkip'), description: t(option.value === 'accept' ? 'workHistoryProposalAcceptDescription' : 'workHistoryProposalSkipDescription') })),
        }],
      },
    },
  }
}

function isSkipLabel(label: string): boolean { return /拒绝|不记|不保存|跳过|skip|reject|not now|^no$/i.test(label) }

export function memoryProposalReplyFromReply(reply: string | readonly QuestionReplyDraft[]): MemoryProposalReply | undefined {
  if (typeof reply === 'string') {
    const text = reply.trim()
    if (text === '') return undefined
    if (/^(拒绝|不记|不保存|跳过|skip|reject|no|否)$/i.test(text)) return { action: 'skip' }
    if (/^(确认|记住|同意|保存|accept|yes|是)$/i.test(text)) return { action: 'accept' }
    return { action: 'accept', sentence: text }
  }
  const first = reply[0]
  const selected = first?.selected ?? []
  if (selected.some(isSkipLabel)) return { action: 'skip' }
  const custom = first?.custom?.trim() ?? ''
  if (custom !== '') return { action: 'accept', sentence: custom }
  if (selected.length > 0) return { action: 'accept' }
  return undefined
}

export async function decideMemoryProposal(record: NotificationRecord, reply: string | readonly QuestionReplyDraft[], fetchImpl: typeof fetch = fetch): Promise<void> {
  const question = record.bubble?.question
  const decision = memoryProposalReplyFromReply(reply)
  if (question === undefined || decision === undefined) throw new Error('请给出确认或拒绝的选择。')
  const response = await fetchImpl(MEMORY_PROPOSAL_PATH, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: question.key, ...decision }),
  })
  if (!response.ok) throw new Error('记忆确认请求没有成功。')
}

export async function dismissMemoryProposal(record: NotificationRecord, fetchImpl: typeof fetch = fetch): Promise<void> {
  const question = record.bubble?.question
  if (question === undefined) return
  const response = await fetchImpl(MEMORY_PROPOSAL_PATH, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: question.key, action: 'dismiss' }), keepalive: true,
  })
  if (!response.ok) throw new Error('关闭记忆确认气泡的请求没有成功。')
}

export interface MemoryProposalPollSources {
  readonly center: NotificationCenter
  readonly fetchImpl?: typeof fetch
  readonly intervalMs?: number
  readonly t?: (key: NotificationLocaleKey) => string
}

export function installMemoryProposalNotifications({ center, fetchImpl = fetch, intervalMs = 2000, t = key => fallbackText[key] ?? key }: MemoryProposalPollSources): () => void {
  const known = new Set<string>(center.getBubbleSnapshot().filter(isMemoryProposalRecord).map(record => record.id))
  let stopped = false
  let pending = false
  const poll = async (): Promise<void> => {
    if (stopped || pending) return
    pending = true
    try {
      const response = await fetchImpl(MEMORY_PROPOSAL_PATH, { credentials: 'same-origin' })
      if (!response.ok) return
      const body = await response.json() as { ok?: boolean; value?: { proposals?: MemoryProposalDto[]; workHistoryProposals?: WorkHistoryProposalDto[] } }
      if (body.ok !== true || !Array.isArray(body.value?.proposals)) return
      const proposals = body.value.proposals
      for (const proposal of proposals) {
        const record = memoryProposalRecord(proposal, t)
        if (known.has(record.id)) continue
        known.add(record.id)
        center.publishBubble(record)
      }
      const workHistoryProposals = Array.isArray(body.value.workHistoryProposals) ? body.value.workHistoryProposals : []
      for (const proposal of workHistoryProposals) {
        const record = workHistoryProposalRecord(proposal, t)
        if (known.has(record.id)) continue
        known.add(record.id)
        center.publishBubble(record)
      }
      const live = new Set([
        ...proposals.map(proposal => `memory-proposal:${proposal.id}`),
        ...workHistoryProposals.map(proposal => `work-history-proposal:${proposal.id}`),
      ])
      for (const record of center.getBubbleSnapshot()) {
        if (isMemoryProposalRecord(record) && !live.has(record.id)) center.dismiss(record.id)
      }
    } catch { /* The next poll retries; a transient network failure leaves existing bubbles untouched. */ }
    finally { pending = false }
  }
  void poll()
  const timer = setInterval(() => { void poll() }, intervalMs)
  return () => { stopped = true; clearInterval(timer) }
}
