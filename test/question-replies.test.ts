import { describe, expect, it, vi } from 'vitest'
import type { NotificationRecord } from '../src/client/notifications/center.ts'
import { buildQuestionReply, dismissPendingQuestion, questionReplyDraft, replyToPendingQuestion, toggleQuestionOption, type PendingQuestionSource } from '../src/client/notifications/question-replies.ts'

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

  it('选项支持单选/多选切换，单选的自由文本会替代已选选项', () => {
    expect(toggleQuestionOption(question, [], '要')).toEqual(['要'])
    expect(toggleQuestionOption(question, ['要'], '不要')).toEqual(['不要'])
    expect(toggleQuestionOption(question, ['要'], '要')).toEqual([])
    const multi = { ...question, multiSelect: true }
    expect(toggleQuestionOption(multi, ['要'], '不要')).toEqual(['要', '不要'])
    expect(toggleQuestionOption(multi, ['要', '不要'], '要')).toEqual(['不要'])
    expect(questionReplyDraft(question, [], '  可以发布  ')).toEqual({ selected: [], custom: '可以发布' })
    expect(questionReplyDraft(question, ['要'], '')).toEqual({ selected: ['要'] })
    expect(questionReplyDraft(multi, ['要'], '补充')).toEqual({ selected: ['要'], custom: '补充' })
  })

  it('预填草稿的问题保留已选选项和编辑文本', () => {
    const draftQuestion = { ...question, draft: '用户更喜欢深色主题。' }
    expect(questionReplyDraft(draftQuestion, ['要'], '用户更喜欢深色主题。')).toEqual({ selected: ['要'], custom: '用户更喜欢深色主题。' })
    expect(questionReplyDraft(draftQuestion, [], '用户更喜欢浅色主题。')).toEqual({ selected: [], custom: '用户更喜欢浅色主题。' })
  })

  it('把选项选择与文本组成结构化答案批次并交给待回答对象', async () => {
    expect(buildQuestionReply(record.bubble!.question!.questions, [
      { selected: ['要'], custom: '' }, { selected: [] },
    ])).toEqual({ answers: [{ id: 'q1', selected: ['要'] }, { id: 'q2', selected: [] }] })
    expect(() => buildQuestionReply(record.bubble!.question!.questions, [{ selected: ['要'] }])).toThrow('答案数量与问题数量不一致')
    const answer = vi.fn(async () => {})
    const source: PendingQuestionSource = { getSnapshot: () => new Map([['b', { key: 'k', answer }]]) }
    await replyToPendingQuestion(source, record, [{ selected: ['要'] }, { selected: [], custom: '补充' }])
    expect(answer).toHaveBeenCalledWith({ answers: [
      { id: 'q1', selected: ['要'] }, { id: 'q2', selected: [], custom: '补充' },
    ] })
  })

  it('关闭提问走取消通道，不提交任何答案', async () => {
    const dismiss = vi.fn(async () => {})
    const answer = vi.fn(async () => {})
    const source: PendingQuestionSource = { getSnapshot: () => new Map([['b', { key: 'k', answer, dismiss }]]) }
    await dismissPendingQuestion(source, record)
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()
    await expect(dismissPendingQuestion({ getSnapshot: () => new Map([['b', { key: 'new', dismiss }]]) }, record)).rejects.toThrow('该提问已失效')
  })
})
