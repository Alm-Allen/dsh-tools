import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-llm'
import { installUsageStatsCapture } from './capture.ts'
import { registerUsageStatsRoute } from './routes.ts'
import { UsageStatsStore } from './store.ts'

export interface UsageStatsInstallOptions {
  readonly filePath?: string
  readonly home?: string
  readonly now?: () => number
}

export { UsageStatsStore, usageStatsDatabasePath, usageStatsStorageDir } from './store.ts'
export type { UsageStatsEntry } from './store.ts'
export { USAGE_STATS_PATH, USAGE_STATS_RANGES, isUsageRange } from '../../shared/usage-stats.ts'
export type { UsageBucket, UsageRange, UsageStatsDto } from '../../shared/usage-stats.ts'

/** 安装全局请求统计、持久化存储和只读路由，并返回同时释放三者的清理函数。 */
export function installUsageStats(ctx: Context, options: UsageStatsInstallOptions = {}): () => void {
  const store = new UsageStatsStore(options)
  const now = options.now ?? Date.now
  let disposeCapture: (() => void) | undefined
  try {
    disposeCapture = installUsageStatsCapture(ctx, entry => store.record(entry), now)
    const disposeRoute = registerUsageStatsRoute(ctx, store)
    return () => {
      disposeCapture?.()
      disposeRoute()
      store.close()
    }
  } catch (error) {
    disposeCapture?.()
    store.close()
    throw error
  }
}
