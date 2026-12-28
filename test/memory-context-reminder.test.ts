import { describe, expect, it } from 'vitest'
import {
  installMemoryReminder,
  isMemoryReminderAgent,
  MEMORY_REMINDER_INTERVAL,
  MEMORY_REMINDER_SOURCE_KIND,
  MEMORY_REMINDER_TEXT,
} from '../src/host/memory/memory-reminder.ts'

interface PreStepDecision {
  kind: 'enter' | 'reject'
  messages?: unknown[]
}

type PreStepHandler = (
  payload: { agent: unknown },
  next: () => Promise<{ kind: 'enter'; messages: unknown[] }>,
) => Promise<PreStepDecision>

function stepEvents(count: number): unknown[] {
  return Array.from({ length: count }, () => ({ type: 'step/start' }))
}

function mainAgent(count: number): { session: { header: object; snapshotEvents: () => unknown[] }; options: object } {
  return { session: { header: { agentPreset: 'standard' }, snapshotEvents: () => stepEvents(count) }, options: {} }
}

function createHarness(periodicReminderEnabled: () => boolean = () => true) {
  let preStep: PreStepHandler | undefined
  let sessionEvent: ((session: object, event: { type: string }) => void) | undefined
  let contextRegistrations = 0
  const ctx = {
    systemPrompt: { context: () => { contextRegistrations += 1; return () => {} } },
    on: (name: string, callback: unknown) => {
      if (name === 'agent/pre-step') preStep = callback as PreStepHandler
      if (name === 'session/event') sessionEvent = callback as (session: object, event: { type: string }) => void
      return () => {}
    },
  } as never
  const stop = installMemoryReminder(ctx, periodicReminderEnabled)
  return { get preStep() { return preStep }, get sessionEvent() { return sessionEvent }, get contextRegistrations() { return contextRegistrations }, stop }
}

describe('memory runtime context reminder', () => {
  it('injects a one-sentence reminder as a standalone message only every 50th step', async () => {
    expect(MEMORY_REMINDER_INTERVAL).toBe(50)
    expect(MEMORY_REMINDER_TEXT).toContain('changed in your understanding')
    const h = createHarness()
    expect(h.contextRegistrations).toBe(0)
    const agent = mainAgent(0)
    const next = async () => ({ kind: 'enter' as const, messages: [] })
    let decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    for (let index = 0; index < 49; index++) h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.kind).toBe('enter')
    expect(decision.messages).toHaveLength(1)
    const message = decision.messages![0] as { content?: unknown[]; source?: Record<string, unknown> }
    expect(message.content).toEqual([{ type: 'text', text: MEMORY_REMINDER_TEXT }])
    expect(message.source).toMatchObject({ kind: MEMORY_REMINDER_SOURCE_KIND, form: 'notice' })
    h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    h.stop()
  })

  it('does not inject the periodic memory reminder when periodic reminders are disabled', async () => {
    const h = createHarness(() => false)
    const decision = await h.preStep!({ agent: mainAgent(50) }, async () => ({ kind: 'enter' as const, messages: [] }))
    expect(decision.messages).toHaveLength(0)
    h.stop()
  })

  it('counts existing step/start events from the session snapshot', async () => {
    const h = createHarness()
    const agent = mainAgent(50)
    const decision = await h.preStep!({ agent }, async () => ({ kind: 'enter' as const, messages: [] }))
    expect(decision.messages).toHaveLength(1)
  })

  it('does not prompt subagents, advisors, or nested delegation sessions', () => {
    expect(isMemoryReminderAgent(undefined)).toBe(false)
    expect(isMemoryReminderAgent(mainAgent(50))).toBe(true)
    expect(isMemoryReminderAgent({ ...mainAgent(50), session: { header: { origin: 'subagent' }, snapshotEvents: () => stepEvents(50) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(50), session: { header: { agentPreset: 'dsh-tools-advisor' }, snapshotEvents: () => stepEvents(50) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(50), session: { header: { delegationDepth: 1 }, snapshotEvents: () => stepEvents(50) } })).toBe(false)
    expect(isMemoryReminderAgent({ ...mainAgent(50), options: { subagentDepth: 1 } })).toBe(false)
  })

  it('allows reminders only in standard and PTC presets', () => {
    const ptc = { ...mainAgent(50), session: { header: { agentPreset: 'ptc' }, snapshotEvents: () => stepEvents(50) } }
    expect(isMemoryReminderAgent(ptc)).toBe(true)
    for (const agentPreset of ['chat', 'minimal', 'cordis', 'custom']) {
      expect(isMemoryReminderAgent({ ...mainAgent(50), session: { header: { agentPreset }, snapshotEvents: () => stepEvents(50) } })).toBe(false)
    }
    expect(isMemoryReminderAgent({
      ...mainAgent(50),
      session: {
        header: {},
        snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'ptc' } }],
      },
    })).toBe(true)
    expect(isMemoryReminderAgent({
      ...mainAgent(50),
      session: {
        header: { agentPreset: 'ptc' },
        snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'chat' } }],
      },
    })).toBe(false)
  })
})
