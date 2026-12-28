import { describe, expect, it } from 'vitest'
import {
  installWorkHistoryGuidance,
  WORK_HISTORY_PROMPT,
  WORK_HISTORY_REMINDER,
  WORK_HISTORY_REMINDER_INTERVAL,
  WORK_HISTORY_REMINDER_SOURCE_KIND,
} from '../src/host/memory/work-history.ts'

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
  let section: { name: string; order: number; text: unknown } | undefined
  let preStep: PreStepHandler | undefined
  let sessionEvent: ((session: object, event: { type: string }) => void) | undefined
  const eventNames: string[] = []
  const ctx = {
    systemPrompt: { section: (value: { name: string; order: number; text: unknown }) => { section = value; return () => {} } },
    on: (name: string, callback: unknown) => {
      eventNames.push(name)
      if (name === 'agent/pre-step') preStep = callback as PreStepHandler
      if (name === 'session/event') sessionEvent = callback as (session: object, event: { type: string }) => void
      return () => {}
    },
  } as never
  const stop = installWorkHistoryGuidance(ctx, periodicReminderEnabled)
  return {
    get section() { return section }, get preStep() { return preStep }, get sessionEvent() { return sessionEvent },
    eventNames, stop,
  }
}

describe('work-history guidance', () => {
  it('keeps the work-history writing rule in the system prompt for main agents only', () => {
    const h = createHarness()
    expect(h.section).toMatchObject({ name: 'dsh-tools:work-history', order: 10050 })
    const sectionText = (h.section?.text as unknown as (context: { session: { header: object } }) => string)({ session: { header: { agentPreset: 'standard' } } })
    expect(sectionText).toContain('只在确有项目内容改动时记录工作历史')
    expect(sectionText).toContain('固定格式为分点记录')
    expect(sectionText).toContain('每一点都是一条陈述句')
    expect(sectionText).toContain('冷淡')
    expect(sectionText).not.toContain('结束本轮')
    expect((h.section?.text as unknown as (context: { session: { header: object } }) => string)({ session: { header: { origin: 'subagent' } } })).toBe('')
    expect(WORK_HISTORY_PROMPT).toContain('陈述句')
    expect(WORK_HISTORY_PROMPT).toContain('重点写清本轮修改的内容')
    expect(WORK_HISTORY_PROMPT).toContain('不要总在结尾追加')
    h.stop()
  })

  it('injects the work-history question every 30 model steps as a separate pre-step message', async () => {
    expect(WORK_HISTORY_REMINDER_INTERVAL).toBe(30)
    expect(WORK_HISTORY_REMINDER).toContain('work_history_write once per affected project')
    expect(WORK_HISTORY_REMINDER).toContain('checks without changes')
    const h = createHarness()
    expect(h.eventNames).not.toContain('agent/turn-stopping')
    const agent = mainAgent(0)
    const next = async () => ({ kind: 'enter' as const, messages: [] })
    let decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    for (let index = 0; index < 29; index++) h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.kind).toBe('enter')
    expect(decision.messages).toHaveLength(1)
    const message = decision.messages![0] as { content?: unknown[]; source?: Record<string, unknown> }
    expect(message.content).toEqual([{ type: 'text', text: WORK_HISTORY_REMINDER }])
    expect(message.source).toMatchObject({ kind: WORK_HISTORY_REMINDER_SOURCE_KIND, form: 'notice' })
    h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(0)
    for (let index = 0; index < 29; index++) h.sessionEvent!(agent.session, { type: 'step/start' })
    decision = await h.preStep!({ agent }, next)
    expect(decision.messages).toHaveLength(1)
    h.stop()
  })

  it('keeps work-history guidance but does not inject the reminder when periodic reminders are disabled', async () => {
    const h = createHarness(() => false)
    const sectionText = (h.section?.text as unknown as (context: { session: { header: object } }) => string)({ session: { header: { agentPreset: 'standard' } } })
    expect(sectionText).toBe(WORK_HISTORY_PROMPT)
    const decision = await h.preStep!({ agent: mainAgent(30) }, async () => ({ kind: 'enter' as const, messages: [] }))
    expect(decision.messages).toHaveLength(0)
    h.stop()
  })

  it('counts existing step/start events from the session snapshot', async () => {
    const h = createHarness()
    const decision = await h.preStep!({ agent: mainAgent(30) }, async () => ({ kind: 'enter' as const, messages: [] }))
    expect(decision.messages).toHaveLength(1)
    const below = await h.preStep!({ agent: mainAgent(31) }, async () => ({ kind: 'enter' as const, messages: [] }))
    expect(below.messages).toHaveLength(0)
    h.stop()
  })

  it('does not prompt subagents, advisors, or nested delegation sessions', async () => {
    const h = createHarness()
    const next = async () => ({ kind: 'enter' as const, messages: [] })
    const agents = [
      { ...mainAgent(30), session: { header: { origin: 'subagent' }, snapshotEvents: () => stepEvents(30) } },
      { ...mainAgent(30), session: { header: { agentPreset: 'dsh-tools-advisor' }, snapshotEvents: () => stepEvents(30) } },
      { ...mainAgent(30), session: { header: { delegationDepth: 1 }, snapshotEvents: () => stepEvents(30) } },
      { ...mainAgent(30), options: { subagentDepth: 1 } },
    ]
    for (const agent of agents) expect((await h.preStep!({ agent }, next)).messages).toHaveLength(0)
    h.stop()
  })

  it('keeps work-history guidance and reminders only in standard and PTC presets', async () => {
    const h = createHarness()
    const sectionText = h.section?.text as unknown as (context: { session: { header: object } }) => string
    expect(sectionText({ session: { header: { agentPreset: 'standard' } } })).toBe(WORK_HISTORY_PROMPT)
    expect(sectionText({ session: { header: { agentPreset: 'ptc' } } })).toBe(WORK_HISTORY_PROMPT)
    for (const agentPreset of ['chat', 'minimal', 'cordis', 'custom']) {
      expect(sectionText({ session: { header: { agentPreset } } })).toBe('')
    }
    const next = async () => ({ kind: 'enter' as const, messages: [] })
    const allowed = { ...mainAgent(30), session: { header: { agentPreset: 'ptc' }, snapshotEvents: () => stepEvents(30) } }
    expect((await h.preStep!({ agent: allowed }, next)).messages).toHaveLength(1)
    const denied = { ...mainAgent(30), session: { header: { agentPreset: 'chat' }, snapshotEvents: () => stepEvents(30) } }
    expect((await h.preStep!({ agent: denied }, next)).messages).toHaveLength(0)
    h.stop()
  })
})
