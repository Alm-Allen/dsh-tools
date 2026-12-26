import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import type { MemoryService } from './service.ts'
import type { MemoryOverview } from './store.ts'
import { isMemoryReminderAgent } from './memory-reminder.ts'

export const MEMORY_OVERVIEW_SOURCE_KIND = 'dsh-tools-memory-overview'
export const MEMORY_OVERVIEW_SUMMARY = '项目记忆概览'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-tools-memory-overview': { readonly kind: 'dsh-tools-memory-overview' } & ContextFormed
  }
}

export function formatMemoryOverview(overview: MemoryOverview): string {
  if (overview.total === 0) return '当前项目暂无记忆。'
  const lines = overview.tagCounts.map(({ tag, count }) => '- ' + JSON.stringify(tag) + '：' + count + ' 条')
  if (overview.untaggedCount > 0) lines.push('- 无标签：' + overview.untaggedCount + ' 条')
  if (overview.reviewCount) lines.push(`- 待核实的项目记忆：${overview.reviewCount} 条，涉及当前任务时先用 memory_research 查证冲突线索。`)
  return lines.join('\n')
}

export function installMemoryOverview(ctx: Context, service: MemoryService): () => void {
  return ctx.on('agent/created', async ({ agent }) => {
    if (!isMemoryReminderAgent(agent)) return
    try {
      const overview = await service.getOverview(agent)
      agent.inject(createUserMessage({
        content: [{ type: 'text', text: formatMemoryOverview(overview) }],
        source: { kind: MEMORY_OVERVIEW_SOURCE_KIND, form: 'notice', summary: MEMORY_OVERVIEW_SUMMARY },
      }))
    } catch (error) {
      try { ctx.logger?.warn('项目记忆概览注入失败：' + (error instanceof Error ? error.message : String(error))) } catch { /* 日志失败不能影响会话创建 */ }
    }
  })
}
