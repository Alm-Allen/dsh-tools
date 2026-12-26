import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import type { MemoryService } from './service.ts'
import type { MemoryOverview } from './store.ts'
import { normalizeProjectRoot } from './project-root.ts'
import { isMemoryReminderAgent } from './memory-reminder.ts'

export const MEMORY_OVERVIEW_SOURCE_KIND = 'dsh-tools-memory-overview'
export const MEMORY_OVERVIEW_SUMMARY = '项目记忆概览'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'dsh-tools-memory-overview': { readonly kind: 'dsh-tools-memory-overview' } & ContextFormed
  }
}

export interface MemoryProjectOverview {
  readonly current: MemoryOverview
  readonly projects: readonly { readonly project: string; readonly count: number }[]
}

export function formatMemoryOverview(overview: MemoryOverview): string {
  if (overview.total === 0) return '当前项目暂无记忆。'
  const lines = overview.tagCounts.map(({ tag, count }) => '- ' + JSON.stringify(tag) + '：' + count + ' 条')
  if (overview.untaggedCount > 0) lines.push('- 无标签：' + overview.untaggedCount + ' 条')
  if (overview.reviewCount) lines.push(`- 待核实的项目记忆：${overview.reviewCount} 条，涉及当前任务时先用 memory_research 查证冲突线索。`)
  return lines.join('\n')
}

export function formatMemoryProjectOverview(overview: MemoryProjectOverview): string {
  const lines = [`当前项目（.）：${overview.current.total} 条`]
  if (overview.current.total > 0) lines.push(formatMemoryOverview(overview.current))
  const childList = overview.projects.filter(item => item.project !== '.')
  if (childList.length > 0) {
    lines.push('可访问的子项目：')
    for (const item of childList) lines.push(`- ${JSON.stringify(item.project)}：${item.count} 条`)
  }
  return lines.join('\n')
}

export async function collectMemoryOverview(service: MemoryService, agent: unknown): Promise<MemoryProjectOverview> {
  const projects = await service.accessibleProjects(agent)
  const context = await service.findContext(agent)
  const current: MemoryOverview = context?.store.getOverview() ?? { total: 0, tagCounts: [], untaggedCount: 0 }
  return { current, projects }
}

interface OverviewAgentLike {
  readonly session?: { readonly header?: { readonly cwd?: unknown } }
}
interface OverviewWorkingDirectoryLike { get?(session: unknown): unknown }

function overviewRootCandidate(ctx: Context, agent: unknown): string | undefined {
  const session = (agent as OverviewAgentLike | undefined)?.session
  if (session === undefined) return undefined
  try {
    const workingDirectory = ctx.get('workingDirectory') as OverviewWorkingDirectoryLike | undefined
    const value = workingDirectory?.get?.(session)
    if (typeof value === 'string' && value.trim() !== '') return value
  } catch { /* 回退到 Session header 的 cwd */ }
  const cwd = session.header?.cwd
  return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined
}

export function installMemoryOverview(ctx: Context, service: MemoryService): () => void {
  return ctx.on('agent/created', async ({ agent }) => {
    if (!isMemoryReminderAgent(agent)) return
    try {
      const candidate = overviewRootCandidate(ctx, agent)
      if (candidate === undefined) return
      await normalizeProjectRoot(candidate)
      const overview = await collectMemoryOverview(service, agent)
      agent.inject(createUserMessage({
        content: [{ type: 'text', text: formatMemoryProjectOverview(overview) }],
        source: { kind: MEMORY_OVERVIEW_SOURCE_KIND, form: 'notice', summary: MEMORY_OVERVIEW_SUMMARY },
      }))
    } catch (error) {
      try { ctx.logger?.warn('项目记忆概览注入失败：' + (error instanceof Error ? error.message : String(error))) } catch { /* 日志失败不能影响会话创建 */ }
    }
  })
}
