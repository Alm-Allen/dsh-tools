import { describe, expect, it } from 'vitest'
import {
  installMemoryReminder,
  isMemoryReminderAgent,
  MEMORY_REMINDER_CONTEXT_NAME,
  MEMORY_REMINDER_CONTEXT_ORDER,
  MEMORY_REMINDER_TEXT,
} from '../src/host/memory/memory-reminder.ts'

interface ReminderContextDefinition {
  name: string
  order: number
  interpolate?: boolean
  required?: boolean
  text: (context: { agent?: unknown; session?: unknown }) => string
}

function stepEvents(count: number): unknown[] {
  return Array.from({ length: count }, () => ({ type: 'step/start' }))
}

function mainAgent(count: number): { session: { header: object; snapshotEvents: () => unknown[] }; options: object } {
  return { session: { header: {}, snapshotEvents: () => stepEvents(count) }, options: {} }
}

describe('memory runtime context reminder', () => {
  it('registers an optional runtime context and prompts only at every 24th step', () => {
    let definition: ReminderContextDefinition | undefined
    let contextDisposed = 0
    const ctx = {
      systemPrompt: { context: (value: ReminderContextDefinition) => { definition = value; return () => { contextDisposed += 1 } } },
      on: () => () => {},
    } as never
    const stop = installMemoryReminder(ctx)

    expect(definition).toMatchObject({ name: MEMORY_REMINDER_CONTEXT_NAME, order: MEMORY_REMINDER_CONTEXT_ORDER, interpolate: false })
    expect(definition?.required).toBeUndefined()
    expect(MEMORY_REMINDER_TEXT).toContain('有没有需要写入或者更新的记忆')
    expect(MEMORY_REMINDER_TEXT).toContain('memory_write')
    expect(MEMORY_REMINDER_TEXT).toContain('memory_update')

    const textAt = (count: number): string => {
      const agent = mainAgent(count)
      return definition!.text({ agent, session: agent.session })
    }
    expect(textAt(0)).toBe('')
    expect(textAt(23)).toBe('')
    expect(textAt(24)).toBe(MEMORY_REMINDER_TEXT)
    expect(textAt(25)).toBe('')
    expect(textAt(48)).toBe(MEMORY_REMINDER_TEXT)

    stop()
    expect(contextDisposed).toBe(1)
  })

  it('tracks live step/start events after the session was first seen', () => {
    let definition: ReminderContextDefinition | undefined
    let sessionEvent: ((session: object, event: { type: string }) => void) | undefined
    const ctx = {
      systemPrompt: { context: (value: ReminderContextDefinition) => { definition = value; return () => {} } },
      on: (name: string, callback: (session: object, event: { type: string }) => void) => {
        if (name === 'session/event') sessionEvent = callback
        return () => {}
      },
    } as never
    installMemoryReminder(ctx)

    const session = { header: {}, snapshotEvents: () => [] }
    const agent = { session, options: {} }
    expect(definition!.text({ agent, session })).toBe('')
    for (let index = 0; index < 23; index++) sessionEvent!(session, { type: 'step/start' })
    expect(definition!.text({ agent, session })).toBe('')
    sessionEvent!(session, { type: 'step/start' })
    expect(definition!.text({ agent, session })).toBe(MEMORY_REMINDER_TEXT)
    for (let index = 0; index < 24; index++) sessionEvent!(session, { type: 'step/start' })
    expect(definition!.text({ agent, session })).toBe(MEMORY_REMINDER_TEXT)
  })

  it('does not prompt subagents, advisors, or nested delegation sessions', () => {
    expect(isMemoryReminderAgent(undefined)).toBe(false)
    expect(isMemoryReminderAgent(mainAgent(24))).toBe(true)
    expect(isMemoryReminderAgent({ ...mainAgent(24), session: { header: { origin: 'subagent' }, snapshotEvents: () => stepEvents(24) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(24), session: { header: { agentPreset: 'dsh-tools-advisor' }, snapshotEvents: () => stepEvents(24) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(24), session: { header: { delegationDepth: 1 }, snapshotEvents: () => stepEvents(24) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(24), options: { subagentDepth: 1 } })).toBe(false)
  })
})
