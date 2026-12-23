import type { NotificationBubbleQuestionItem, NotificationRecord } from './center.ts'

export interface PendingQuestionAnswerItem {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface PendingQuestionAnswer {
  readonly answers: readonly PendingQuestionAnswerItem[]
}

export interface PendingQuestionValue {
  readonly key: string
  answer?(answer: PendingQuestionAnswer): Promise<void>
}

export interface PendingQuestionSource {
  getSnapshot(): ReadonlyMap<string, PendingQuestionValue>
}

export function buildQuestionReply(questions: readonly NotificationBubbleQuestionItem[], reply: string): PendingQuestionAnswer {
  const text = reply.trim()
  if (text === '') throw new Error('回复内容不能为空')
  return {
    answers: questions.map((question, index) => ({
      id: question.id,
      selected: [],
      ...(index === 0 ? { custom: text } : {}),
    })),
  }
}

export async function replyToPendingQuestion(
  source: PendingQuestionSource,
  record: NotificationRecord,
  reply: string,
): Promise<void> {
  const question = record.bubble?.question
  if (question === undefined) throw new Error('这条通知没有可回复的提问')
  const pending = source.getSnapshot().get(question.sessionId)
  if (pending === undefined || pending.key !== question.key || typeof pending.answer !== 'function') {
    throw new Error('该提问已失效，请在会话中查看')
  }
  await pending.answer(buildQuestionReply(question.questions, reply))
}

