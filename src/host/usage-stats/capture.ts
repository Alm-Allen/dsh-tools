import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { UsageStatsEntry } from './store.ts'

export type UsageStatsStreamListener = (
  options: GenerateOptions,
  next: () => AsyncIterable<StreamChunk>,
) => AsyncIterable<StreamChunk>

export interface UsageStatsCaptureContext {
  on?(event: 'llm/stream', listener: UsageStatsStreamListener, options?: { readonly global?: boolean }): unknown
}

export type UsageStatsRecorder = (entry: UsageStatsEntry) => void

function safeNow(now: () => number): number {
  try {
    const value = now()
    return Number.isFinite(value) ? value : Date.now()
  } catch {
    return Date.now()
  }
}

function tokenCount(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(Math.trunc(value), Number.MAX_SAFE_INTEGER)
}

function usageCounts(usage: TokenUsage | undefined): Pick<UsageStatsEntry, 'input' | 'hit' | 'output' | 'reported'> {
  if (usage === undefined) return { input: 0, hit: 0, output: 0, reported: 0 }
  return {
    // DSH 的 inputTokens 不含缓存；input 口径是未缓存输入加缓存写入，缓存读另列 hit
    input: tokenCount(usage.inputTokens + tokenCount(usage.cacheWriteTokens)),
    hit: tokenCount(usage.cacheReadTokens),
    // outputTokens 已包含模型输出，不把 reasoningTokens 再加一次；totalTokens 来源口径不同，不参与汇总
    output: tokenCount(usage.outputTokens),
    reported: 1,
  }
}

/** 在全局 `llm/stream` 瀑布里旁路观察请求；只读取 provider、model 和 usage，不碰消息和文本。 */
export function installUsageStatsCapture(
  ctx: UsageStatsCaptureContext,
  record: UsageStatsRecorder,
  now: () => number = Date.now,
): () => void {
  if (typeof ctx.on !== 'function') return () => {}
  const listener: UsageStatsStreamListener = (request, next) => {
    const startedAt = safeNow(now)
    let usage: TokenUsage | undefined
    let settled = false

    const settle = (): void => {
      if (settled) return
      settled = true
      try {
        const durationMs = Math.max(0, Math.trunc(safeNow(now) - startedAt))
        const counts = usageCounts(usage)
        record({
          at: startedAt,
          provider: typeof request.provider === 'string' ? request.provider : '',
          model: typeof request.model === 'string' ? request.model : '',
          durationMs,
          requests: 1,
          ...counts,
        })
      } catch {
        // 统计或持久化失败不能影响原请求和原错误
      }
    }

    let source: AsyncIterable<StreamChunk>
    try {
      source = next()
    } catch (error) {
      settle()
      throw error
    }

    const tracked = (async function* trackUsageStats() {
      try {
        for await (const chunk of source) {
          if (chunk.type === 'usage') usage = chunk.usage
          yield chunk
        }
      } finally {
        settle()
      }
    })()
    return tracked
  }
  const dispose = ctx.on('llm/stream', listener, { global: true })
  return () => { if (typeof dispose === 'function') dispose() }
}
