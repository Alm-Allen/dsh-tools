import { describe, expect, it } from 'vitest'
import type { NotificationRecord } from '../src/client/notifications/center.ts'
import { isMemoryProjectRegistrationBubble, isMemoryProjectRegistrationQuestion, memoryProjectRegistrationChoices, memoryProjectRegistrationReply } from '../src/client/notifications/memory-registration.ts'
import { MEMORY_PROJECT_REGISTRATION_QUESTION_ID } from '../src/shared/memory-registration.ts'

const question = {
  id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID,
  question: '登记这些目录吗？',
  options: [{ label: 'packages/a' }, { label: 'packages/b' }],
  multiSelect: true,
}
const record: NotificationRecord = {
  id: 'pending:a:registration', source: 'pending', title: '项目记忆范围登记', message: '会话 A', createdAt: 1,
  bubble: { question: { sessionId: 'a', key: 'registration', questions: [question] } },
}

describe('memory registration notification helpers', () => {
  it('识别项目记忆登记问题并只保留原选项中的选中目录', () => {
    expect(isMemoryProjectRegistrationQuestion(question)).toBe(true)
    expect(isMemoryProjectRegistrationQuestion({ id: 'other' })).toBe(false)
    expect(isMemoryProjectRegistrationBubble(record)).toBe(true)
    expect(memoryProjectRegistrationChoices(question)).toEqual(['packages/a', 'packages/b'])
    expect(memoryProjectRegistrationReply(question, ['packages/b', 'packages/a', 'packages/a', 'not-offered'])).toEqual([
      { selected: ['packages/b', 'packages/a'] },
    ])
  })
})
