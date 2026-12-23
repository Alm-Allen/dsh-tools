import { describe, expect, it, vi } from 'vitest'
import type { NotificationRecord } from '../src/client/notifications/center.ts'
import { buildQuestionReply, replyToPendingQuestion, type PendingQuestionSource } from '../src/client/notifications/question-replies.ts'

const question = { id: 'q1', question: '要一起发布吗？', detail: '确认后会立即继续', header: '发布确认', options: [{ label: '要' }, { label: '不要' }] }
const record: NotificationRecord = {
  id: 'pending:b:k', source: 'pending', title: '等待你回答', message: '会话 B', createdAt: 1,
  bubble: { question: { sessionId: 'b', key: 'k', questions: [question, { id: 'q2', question: '还有其他补充吗？' }] } },
}

describe('other-session question replies', () => {
  it('为整批问题构造完整答案，回复文本落在第一个问题上', () => {
    expect(buildQuestionReply(record.bubble!.question!.questions, '  可以发布  ')).toEqual({ answers: [
      { id: 'q1', selected: [], custom: '可以发布' },
      { id: 'q2', selected: [] },
    ] })
    expect(() => buildQuestionReply(record.bubble!.question!.questions, '   ')).toThrow('回复内容不能为空')
  })

  it('只向仍持有同一 key 的待回答对象提交答案', async () => {
    const answer = vi.fn(async () => {})
    const source: PendingQuestionSource = { getSnapshot: () => new Map([['b', { key: 'k', answer }]]) }
    await replyToPendingQuestion(source, record, '可以发布')
    expect(answer).toHaveBeenCalledWith({ answers: [
      { id: 'q1', selected: [], custom: '可以发布' }, { id: 'q2', selected: [] },
    ] })
  })

  it('提问已替换或没有可回复内容时拒绝提交', async () => {
    const stale: PendingQuestionSource = { getSnapshot: () => new Map([['b', { key: 'new-key', answer: vi.fn() }]]) }
    await expect(replyToPendingQuestion(stale, record, '回复')).rejects.toThrow('该提问已失效')
    const plain: NotificationRecord = { id: 'x', source: 'turn', title: 't', message: 'm', createdAt: 1 }
    await expect(replyToPendingQuestion(stale, plain, '回复')).rejects.toThrow('没有可回复的提问')
  })
})

