import { MEMORY_PROJECT_REGISTRATION_QUESTION_ID } from '../../shared/memory-registration.ts'
import type { NotificationBubbleQuestionItem, NotificationRecord } from './center.ts'
import type { QuestionReplyDraft } from './question-replies.ts'

export function isMemoryProjectRegistrationQuestion(question: Pick<NotificationBubbleQuestionItem, 'id'> | undefined): boolean {
  return question?.id === MEMORY_PROJECT_REGISTRATION_QUESTION_ID
}

export function isMemoryProjectRegistrationBubble(record: NotificationRecord): boolean {
  return record.bubble?.question?.questions.some(question => isMemoryProjectRegistrationQuestion(question)) === true
}

export function memoryProjectRegistrationChoices(question: NotificationBubbleQuestionItem): readonly string[] {
  return (question.options ?? []).map(option => option.label)
}

export function memoryProjectRegistrationReply(
  question: NotificationBubbleQuestionItem,
  selected: readonly string[],
): readonly QuestionReplyDraft[] {
  const choices = new Set(memoryProjectRegistrationChoices(question))
  const selectedChoices = [...new Set(selected.filter(label => choices.has(label)))]
  return question.id === MEMORY_PROJECT_REGISTRATION_QUESTION_ID
    ? [{ selected: selectedChoices }]
    : [{ selected: [] }]
}
