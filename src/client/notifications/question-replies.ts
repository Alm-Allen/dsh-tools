import type { NotificationBubbleQuestionItem, NotificationRecord } from './center.ts'

export interface PendingQuestionAnswerItem {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface PendingQuestionAnswer {
  readonly answers: readonly PendingQuestionAnswerItem[]
}

export interface QuestionReplyDraft {
  readonly selected: readonly string[]
  readonly custom?: string
}

export interface PendingQuestionValue {
  readonly key: string
  answer?(answer: PendingQuestionAnswer): Promise<void>
  dismiss?(): Promise<void>
}

export interface PendingQuestionSource {
  getSnapshot(): ReadonlyMap<string, PendingQuestionValue>
}

export function toggleQuestionOption(question: NotificationBubbleQuestionItem, selected: readonly string[], label: string): readonly string[] {
  if (question.multiSelect === true) {
    return selected.includes(label) ? selected.filter(item => item !== label) : [...selected, label]
  }
  return selected.includes(label) ? [] : [label]
}

export function questionReplyDraft(question: NotificationBubbleQuestionItem, selected: readonly string[], reply: string): QuestionReplyDraft {
  const text = reply.trim()
  if (question.multiSelect !== true && text !== '' && question.draft === undefined) return { selected: [], custom: text }
  return { selected: [...selected], ...(text === '' ? {} : { custom: text }) }
}

export function buildQuestionReply(questions: readonly NotificationBubbleQuestionItem[], reply: string | readonly QuestionReplyDraft[]): PendingQuestionAnswer {
  if (typeof reply !== 'string') {
    if (reply.length !== questions.length) throw new Error('答案数量与问题数量不一致')
    return {
      answers: questions.map((question, index) => {
        const draft = reply[index] ?? { selected: [] }
        const custom = draft.custom?.trim() ?? ''
        return { id: question.id, selected: [...draft.selected], ...(custom === '' ? {} : { custom }) }
      }),
    }
  }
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
  reply: string | readonly QuestionReplyDraft[],
): Promise<void> {
  const question = record.bubble?.question
  if (question === undefined) throw new Error('这条通知没有可回复的提问')
  const pending = source.getSnapshot().get(question.sessionId)
  if (pending === undefined || pending.key !== question.key || typeof pending.answer !== 'function') {
    throw new Error('该提问已失效，请在会话中查看')
  }
  await pending.answer(buildQuestionReply(question.questions, reply))
}

export async function dismissPendingQuestion(
  source: PendingQuestionSource,
  record: NotificationRecord,
): Promise<void> {
  const question = record.bubble?.question
  if (question === undefined) throw new Error('这条通知没有可关闭的提问')
  const pending = source.getSnapshot().get(question.sessionId)
  if (pending === undefined || pending.key !== question.key || typeof pending.dismiss !== 'function') {
    throw new Error('该提问已失效，请在会话中查看')
  }
  await pending.dismiss()
}
