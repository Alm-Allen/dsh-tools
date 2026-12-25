import { describe, expect, it } from 'vitest'
import { installWorkHistoryGuidance, hasWorkHistoryToolCall, WORK_HISTORY_PROMPT, WORK_HISTORY_REMINDER, WORK_HISTORY_REMINDER_SOURCE_KIND } from '../src/host/memory/work-history.ts'

describe('work-history turn guidance', () => {
  it('adds the work-history rule to the system prompt and steers a completed turn that missed it once', () => {
    let section: { name: string; order: number; text: string } | undefined
    let stopping: ((payload: { agent: unknown; turn: number; signal: { aborted: boolean } }) => void) | undefined
    const ctx = {
      systemPrompt: { section: (value: { name: string; order: number; text: string }) => { section = value; return () => {} } },
      on: (name: string, callback: (payload: { agent: unknown; turn: number; signal: { aborted: boolean } }) => void) => {
        if (name === 'agent/turn-stopping') stopping = callback
        return () => {}
      },
    } as never
    const stop = installWorkHistoryGuidance(ctx)
    expect(section).toMatchObject({ name: 'dsh-tools:work-history', order: 10050 })
    const sectionText = (section?.text as unknown as (context: { session: { header: object } }) => string)({ session: { header: {} } })
    expect(sectionText).toContain('只在确有项目内容改动时记录工作历史')
    expect(sectionText).toContain('本轮实际新增或修改了项目内容（如代码、配置、文档）')
    expect(sectionText).toContain('只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次，不要记录')
    expect(sectionText).not.toContain('每轮结束前，思考一下是否需要记录工作历史')
    expect(sectionText).toContain('固定格式为分点记录')
    expect(sectionText).toContain('每一点都是一条陈述句')
    expect(sectionText).toContain('冷淡')
    expect(sectionText).toContain('重点写清本轮修改的内容')
    expect(sectionText).toContain('不要总在结尾追加')
    expect((section?.text as unknown as (context: { session: { header: object } }) => string)({ session: { header: { origin: 'subagent' } } })).toBe('')
    expect(WORK_HISTORY_PROMPT).toContain('陈述句')
    expect(WORK_HISTORY_PROMPT).toContain('固定格式为分点记录')
    expect(WORK_HISTORY_PROMPT).toContain('重点写清本轮修改的内容')
    expect(WORK_HISTORY_PROMPT).toContain('不要总在结尾追加')
    expect(WORK_HISTORY_REMINDER).toContain('重点写清本轮修改的内容')
    expect(WORK_HISTORY_REMINDER).toContain('只在确有项目内容改动时记录工作历史')
    expect(WORK_HISTORY_REMINDER).toContain('只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次，不要记录')
    const steered: unknown[] = []
    const agent = { session: { header: {}, snapshotEvents: () => [] }, options: {}, steer: (message: unknown) => { steered.push(message) } }
    stopping!({ agent, turn: 1, signal: { aborted: false } })
    expect(steered).toHaveLength(1)
    const message = steered[0] as { content?: Array<{ text?: string }>; source?: { kind?: string } }
    expect(message.source?.kind).toBe(WORK_HISTORY_REMINDER_SOURCE_KIND)
    expect(message.content?.[0]?.text).toContain(WORK_HISTORY_REMINDER.slice(0, 20))
    stopping!({ agent, turn: 1, signal: { aborted: false } })
    expect(steered).toHaveLength(1)
    expect(hasWorkHistoryToolCall({ session: { snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }, { type: 'tool/call', data: { name: 'work_history_write', turn: 1 } }] } }, 1)).toBe(true)
    expect(hasWorkHistoryToolCall({ session: { snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }, { type: 'tool/ptc-dispatch', data: { name: 'work_history_write' } }] } }, 1)).toBe(true)
    const called = { session: { header: {}, snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }, { type: 'tool/call', data: { name: 'work_history_write', turn: 1 } }] }, options: {}, steer: () => { throw new Error('should not steer') } }
    stopping!({ agent: called, turn: 1, signal: { aborted: false } })
    stop()
  })

  it('does not steer cancelled or subagent turns', () => {
    let stopping: ((payload: { agent: unknown; turn: number; signal: { aborted: boolean } }) => void) | undefined
    const ctx = {
      systemPrompt: { section: () => () => {} },
      on: (name: string, callback: (payload: { agent: unknown; turn: number; signal: { aborted: boolean } }) => void) => { if (name === 'agent/turn-stopping') stopping = callback; return () => {} },
    } as never
    installWorkHistoryGuidance(ctx)
    let calls = 0
    const agent = { session: { header: { origin: 'subagent' }, snapshotEvents: () => [] }, options: {}, steer: () => { calls++ } }
    stopping!({ agent, turn: 2, signal: { aborted: false } })
    stopping!({ agent: { ...agent, session: { header: {}, snapshotEvents: () => [] } }, turn: 2, signal: { aborted: true } })
    expect(calls).toBe(0)
  })
})
