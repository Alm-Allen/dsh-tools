import type { Context } from '@deepseek-ai/cordis'

export const MEMORY_REMINDER_CONTEXT_NAME = 'dsh-tools:memory-reminder'
// 排在各内置操作上下文之后、本机路径类上下文（200）之前
export const MEMORY_REMINDER_CONTEXT_ORDER = 125
export const MEMORY_REMINDER_INTERVAL = 24
export const MEMORY_REMINDER_TEXT = '记忆检查：请回顾当前会话，有没有需要写入或者更新的记忆？如需新建项目记忆，先用 memory_search 查重，再用 memory_write 提交提案；如需修正已有记忆，用 memory_update。只记录以后会话仍有用的事实、偏好、决定或约定，不要记录临时任务状态、猜测或敏感信息。无论有没有，都继续当前工作，不要向用户提及这条提醒。'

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
  // 上下文 provider 每步会多次求值，首次读完整历史，之后按 session/event 增量维护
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

  const stopContext = ctx.systemPrompt.context({
    name: MEMORY_REMINDER_CONTEXT_NAME,
    order: MEMORY_REMINDER_CONTEXT_ORDER,
    interpolate: false,
    text: context => {
      if (!isMemoryReminderAgent(context.agent)) return ''
      const session = context.session ?? context.agent?.session
      if (session === undefined) return ''
      const count = stepCountFor(session)
      return count > 0 && count % MEMORY_REMINDER_INTERVAL === 0 ? MEMORY_REMINDER_TEXT : ''
    },
  })

  return () => {
    stopContext()
    stopStepCount()
  }
}
