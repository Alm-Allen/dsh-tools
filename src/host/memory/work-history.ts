import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { WORK_HISTORY_TOOL_NAME, WORK_HISTORY_TURN_GUIDELINE, WORK_HISTORY_WRITING_GUIDELINE } from '../../shared/memory-contracts.ts'

export const WORK_HISTORY_PROMPT_SECTION = 'dsh-tools:work-history'
export const WORK_HISTORY_REMINDER_SOURCE_KIND = 'dsh-tools-work-history-reminder'
export const WORK_HISTORY_PROMPT = `工作历史：${WORK_HISTORY_TURN_GUIDELINE} ${WORK_HISTORY_WRITING_GUIDELINE}`
export const WORK_HISTORY_REMINDER = `本轮即将结束，请思考一下是否需要记录工作历史。需要时再调用 work_history_write 保存本轮工作历史。${WORK_HISTORY_WRITING_GUIDELINE} 保存后直接结束本轮，不要等待、追问或核查结果。`

export function normalizeWorkHistoryContent(value: string): string {
  const content = value.replace(/\r\n?/g, '\n').trim()
  if (content === '') throw new Error('工作历史内容不能为空。')
  return content
}

export function workHistoryMemoryTitle(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim()
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-tools-work-history-reminder': { readonly kind: 'dsh-tools-work-history-reminder' } & ContextFormed
  }
}

interface WorkHistoryAgent {
  readonly session?: {
    readonly id?: unknown
    readonly header?: { readonly origin?: unknown; readonly delegationDepth?: unknown; readonly agentPreset?: unknown }
    readonly snapshotEvents?: () => readonly unknown[]
  }
  readonly options?: { readonly subagentDepth?: unknown }
  steer?(message: unknown): void
}

function isWorkHistoryAgent(agent: WorkHistoryAgent): boolean {
  if (agent.session === undefined) return false
  const header = agent.session.header
  if (header?.origin === 'subagent' || header?.agentPreset === 'dsh-tools-advisor') return false
  return (header?.delegationDepth ?? 0) === 0 && (agent.options?.subagentDepth ?? 0) === 0
}

export function hasWorkHistoryToolCall(agent: unknown, turn: number): boolean {
  const session = (agent as WorkHistoryAgent | undefined)?.session
  const events = session?.snapshotEvents?.() ?? []
  let turnStart = -1
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index] as { type?: unknown; data?: { turn?: unknown } } | undefined
    if (event?.type === 'turn/start' && event.data?.turn === turn) { turnStart = index; break }
  }
  if (turnStart === -1) return false
  return events.slice(turnStart + 1).some(event => {
    const value = event as { type?: unknown; data?: { name?: unknown; turn?: unknown } } | undefined
    if (value?.data?.name !== WORK_HISTORY_TOOL_NAME) return false
    if (value.type === 'tool/call') return value.data?.turn === turn
    return value.type === 'tool/ptc-dispatch' || value.type === 'tool/ptc-dispatch-start'
  })
}

export function installWorkHistoryGuidance(ctx: Context): () => void {
  const stopSection = ctx.systemPrompt.section({
    name: WORK_HISTORY_PROMPT_SECTION,
    order: 10050,
    text: context => isWorkHistoryAgent({ session: context.session as WorkHistoryAgent['session'] }) ? WORK_HISTORY_PROMPT : '',
  })
  const reminded = new WeakMap<object, Set<number>>()
  const stopBoundary = ctx.on('agent/turn-stopping', payload => {
    const { turn, signal } = payload
    const agent = payload.agent as unknown as WorkHistoryAgent
    if (signal.aborted || !isWorkHistoryAgent(agent) || hasWorkHistoryToolCall(agent, turn)) return
    let turns = reminded.get(agent)
    if (turns === undefined) { turns = new Set<number>(); reminded.set(agent, turns) }
    if (turns.has(turn)) return
    turns.add(turn)
    agent.steer?.(createUserMessage({
      content: [{ type: 'text', text: `<system-reminder>\n${WORK_HISTORY_REMINDER}\n</system-reminder>` }],
      source: { kind: WORK_HISTORY_REMINDER_SOURCE_KIND, form: 'notice', summary: '工作历史写入提醒' },
    }))
  })
  return () => {
    stopBoundary()
    stopSection()
  }
}
