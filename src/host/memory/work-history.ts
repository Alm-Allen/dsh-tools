import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm/types'
import { WORK_HISTORY_TURN_GUIDELINE, WORK_HISTORY_WRITING_GUIDELINE } from '../../shared/memory-contracts.ts'
import { isMemoryModeSession, readAgentPreset } from './mode.ts'

export const WORK_HISTORY_PROMPT_SECTION = 'dsh-tools:work-history'
export const WORK_HISTORY_REMINDER_SOURCE_KIND = 'dsh-tools-work-history-reminder'
export const WORK_HISTORY_REMINDER_INTERVAL = 30
export const WORK_HISTORY_PROMPT = `工作历史：${WORK_HISTORY_TURN_GUIDELINE} ${WORK_HISTORY_WRITING_GUIDELINE} 涉及多个项目时，按实际改动分别记录，project 使用 memory_projects 返回的相对路径。父项目只记跨项目的共同变更，不重复子项目的细节。`
export const WORK_HISTORY_REMINDER = 'If you changed project content this turn, use work_history_write once per affected project not yet recorded. Skip reviews, discussion and checks without changes.'

export function normalizeWorkHistoryContent(value: string): string {
  const content = value.replace(/\r\n?/g, '\n').trim()
  if (content === '') throw new Error('工作历史内容不能为空。')
  return content
}

export function workHistoryMemoryTitle(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim()
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-tools-work-history-reminder': { readonly kind: 'dsh-tools-work-history-reminder' } & ContextFormed
  }
}

interface WorkHistoryAgent {
  readonly ctx?: Context
  readonly session?: {
    readonly id?: unknown
    readonly header?: { readonly origin?: unknown; readonly delegationDepth?: unknown; readonly agentPreset?: unknown }
    readonly snapshotEvents?: () => readonly unknown[]
  }
  readonly options?: { readonly subagentDepth?: unknown }
}

function isWorkHistoryAgent(agent: WorkHistoryAgent): boolean {
  if (agent.session === undefined) return false
  const header = agent.session.header
  if (header?.origin === 'subagent' || readAgentPreset(agent.session, agent.ctx) === 'dsh-tools-advisor') return false
  if (!isMemoryModeSession(agent.session, agent.ctx)) return false
  return (header?.delegationDepth ?? 0) === 0 && (agent.options?.subagentDepth ?? 0) === 0
}

function countStepStarts(session: object): number {
  const events = (session as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.() ?? []
  let count = 0
  for (const event of events) if ((event as { type?: unknown } | undefined)?.type === 'step/start') count += 1
  return count
}

export function installWorkHistoryGuidance(ctx: Context, periodicReminderEnabled: () => boolean = () => true): () => void {
  const stopSection = ctx.systemPrompt.section({
    name: WORK_HISTORY_PROMPT_SECTION,
    order: 10050,
    text: context => isWorkHistoryAgent((context.scope ?? { session: context.session }) as WorkHistoryAgent) ? WORK_HISTORY_PROMPT : '',
  })
  // 首次读完整历史，之后按 session/event 增量维护
  const stepCounts = new WeakMap<object, number>()

  const stepCountFor = (session: object): number => {
    const cached = stepCounts.get(session)
    if (cached !== undefined) return cached
    const count = countStepStarts(session)
    stepCounts.set(session, count)
    return count
  }

  const stopStepCount = ctx.on('session/event', (session, event) => {
    if (event.type !== 'step/start') return
    const count = stepCounts.get(session)
    if (count !== undefined) stepCounts.set(session, count + 1)
  })

  const stopPreStep = ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || !periodicReminderEnabled() || !isWorkHistoryAgent(payload.agent as unknown as WorkHistoryAgent)) return decision
    const count = stepCountFor(payload.agent.session)
    if (count <= 0 || count % WORK_HISTORY_REMINDER_INTERVAL !== 0) return decision
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{ type: 'text', text: WORK_HISTORY_REMINDER }],
          source: { kind: WORK_HISTORY_REMINDER_SOURCE_KIND, form: 'notice', summary: '工作历史记录提醒' },
        }),
      ],
    }
  })
  return () => {
    stopPreStep()
    stopStepCount()
    stopSection()
  }
}
