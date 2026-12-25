import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'

export const MEMORY_REMINDER_SOURCE_KIND = 'dsh-tools-memory-reminder'
export const MEMORY_REMINDER_INTERVAL = 50
export const MEMORY_REMINDER_TEXT = 'Look back at this conversation: is there anything worth leaving for your future self? Is any existing memory now out of date or in conflict with what you learned? Search first, then decide whether to write, update, or delete.'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-tools-memory-reminder': { readonly kind: 'dsh-tools-memory-reminder' } & ContextFormed
  }
}

interface MemoryReminderAgent {
  readonly session?: {
    readonly header?: { readonly origin?: unknown; readonly delegationDepth?: unknown; readonly agentPreset?: unknown }
  }
  readonly options?: { readonly subagentDepth?: unknown }
}

export function isMemoryReminderAgent(agent: unknown): boolean {
  const candidate = agent as MemoryReminderAgent | undefined
  if (candidate?.session === undefined) return false
  const header = candidate.session.header
  if (header?.origin === 'subagent' || header?.agentPreset === 'dsh-tools-advisor') return false
  return (header?.delegationDepth ?? 0) === 0 && (candidate.options?.subagentDepth ?? 0) === 0
}

function countStepStarts(session: object): number {
  const events = (session as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.() ?? []
  let count = 0
  for (const event of events) if ((event as { type?: unknown } | undefined)?.type === 'step/start') count += 1
  return count
}

export function installMemoryReminder(ctx: Context): () => void {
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
    if (decision.kind !== 'enter' || !isMemoryReminderAgent(payload.agent)) return decision
    const count = stepCountFor(payload.agent.session)
    if (count <= 0 || count % MEMORY_REMINDER_INTERVAL !== 0) return decision
    return {
      ...decision,
      messages: [
        ...decision.messages,
        createUserMessage({
          content: [{ type: 'text', text: MEMORY_REMINDER_TEXT }],
          source: { kind: MEMORY_REMINDER_SOURCE_KIND, form: 'notice', summary: '记忆检查' },
        }),
      ],
    }
  })

  return () => {
    stopPreStep()
    stopStepCount()
  }
}
