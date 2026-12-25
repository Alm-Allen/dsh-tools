import { describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { decideMemoryProposal, dismissMemoryProposal, installMemoryProposalNotifications, memoryProposalRecord, memoryProposalReplyFromReply, workHistoryProposalRecord } from '../src/client/memory/proposal-notifications.ts'
import { MEMORY_PROPOSAL_ACCEPT_LABEL, MEMORY_PROPOSAL_OPTIONS, MEMORY_PROPOSAL_QUESTION, MEMORY_PROPOSAL_SKIP_LABEL, MEMORY_SENTENCE_GUIDELINE, WORK_HISTORY_PROPOSAL_QUESTION } from '../src/shared/memory-contracts.ts'

const proposal = { id: 'p1', sessionId: 's', sentence: '用户更喜欢暗色主题。', kind: 'preference' as const, tags: [], createdAt: 5, question: MEMORY_PROPOSAL_QUESTION, options: MEMORY_PROPOSAL_OPTIONS }

describe('memory proposal notifications', () => {
  it('renders an editable question bubble with save and skip options', () => {
    const record = memoryProposalRecord(proposal)
    expect(record.source).toBe('memory-proposal')
    expect(record.bubble?.question?.questions[0]).toMatchObject({ question: MEMORY_PROPOSAL_QUESTION, draft: proposal.sentence, detail: '可以直接修改这句话，确认后保存。' })
    expect(record.bubble?.question?.questions[0]?.options?.map(option => option.label)).toEqual([MEMORY_PROPOSAL_ACCEPT_LABEL, MEMORY_PROPOSAL_SKIP_LABEL])
    expect(memoryProposalReplyFromReply([{ selected: [MEMORY_PROPOSAL_ACCEPT_LABEL], custom: proposal.sentence }])).toEqual({ action: 'accept', sentence: proposal.sentence })
    expect(memoryProposalReplyFromReply([{ selected: [MEMORY_PROPOSAL_SKIP_LABEL] }])).toEqual({ action: 'skip' })
    expect(memoryProposalReplyFromReply([{ selected: [], custom: '用户更喜欢浅色主题。' }])).toEqual({ action: 'accept', sentence: '用户更喜欢浅色主题。' })
    expect(MEMORY_SENTENCE_GUIDELINE).toContain('通常用陈述句')
    expect(MEMORY_SENTENCE_GUIDELINE).not.toContain('work_history')
  })

  it('renders a dedicated long-form work-history proposal bubble', () => {
    const record = workHistoryProposalRecord({ id: 'w1', sessionId: 's', content: '完成接口改造。测试通过。', createdAt: 5, question: WORK_HISTORY_PROPOSAL_QUESTION, options: MEMORY_PROPOSAL_OPTIONS })
    expect(record.id).toBe('work-history-proposal:w1')
    expect(record.source).toBe('work-history-proposal')
    expect(record.bubble?.question?.questions[0]).toMatchObject({ question: WORK_HISTORY_PROPOSAL_QUESTION, draft: '完成接口改造。测试通过。' })
    expect(record.bubble?.question?.questions[0]?.options?.map(option => option.label)).toEqual([MEMORY_PROPOSAL_ACCEPT_LABEL, MEMORY_PROPOSAL_SKIP_LABEL])
  })

  it('polls pending proposals into the bubble center and posts the chosen action with the edited sentence', async () => {
    const center = createNotificationCenter()
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (init?.method === 'POST') return new Response(JSON.stringify({ ok: true }), { status: 200 })
      return new Response(JSON.stringify({ ok: true, value: { proposals: [proposal] } }), { status: 200 })
    }) as unknown as typeof fetch
    const stop = installMemoryProposalNotifications({ center, fetchImpl, intervalMs: 60_000 })
    await vi.waitFor(() => expect(center.getBubbleSnapshot()).toHaveLength(1))
    expect(center.getSnapshot()).toHaveLength(0)
    const record = center.getBubbleSnapshot()[0]!
    expect(record.bubble?.question?.questions[0]?.draft).toBe(proposal.sentence)
    await decideMemoryProposal(record, [{ selected: [], custom: '用户更喜欢浅色主题。' }], fetchImpl)
    const post = calls.find(call => call.init?.method === 'POST')!
    expect(String(post.init!.body)).toContain('"action":"accept"')
    expect(String(post.init!.body)).toContain('用户更喜欢浅色主题。')
    center.dismiss(record.id)
    stop()
  })

  it('dismisses a proposal through a silent action so a fresh poller does not show it again', async () => {
    let pending: (typeof proposal)[] = [proposal]
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action?: string }
        if (body.action === 'dismiss') pending = []
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true, value: { proposals: pending } }), { status: 200 })
    }) as unknown as typeof fetch
    const center = createNotificationCenter()
    const stop = installMemoryProposalNotifications({ center, fetchImpl, intervalMs: 60_000 })
    await vi.waitFor(() => expect(center.getBubbleSnapshot()).toHaveLength(1))
    const record = center.getBubbleSnapshot()[0]!
    await dismissMemoryProposal(record, fetchImpl)
    const dismissCall = calls.find(call => call.init?.method === 'POST')!
    expect(JSON.parse(String(dismissCall.init!.body))).toEqual({ id: proposal.id, action: 'dismiss' })
    stop()
    center.dismiss(record.id)
    const countBeforeRestart = calls.length
    const restarted = createNotificationCenter()
    const stopRestarted = installMemoryProposalNotifications({ center: restarted, fetchImpl, intervalMs: 60_000 })
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(countBeforeRestart))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(restarted.getBubbleSnapshot()).toEqual([])
    expect(restarted.getSnapshot()).toEqual([])
    stopRestarted()
  })
})
