import type { Context } from '@deepseek-ai/cordis'
import { MemoryService } from './service.ts'
import { MemoryProposalService, registerMemoryProposalRoute } from './proposals.ts'
import { registerMemoryTools } from './tools.ts'
import { registerMemoryManagementRoute } from './management.ts'
import { installWorkHistoryGuidance } from './work-history.ts'
import { installMemoryReminder } from './memory-reminder.ts'

export function installMemory(ctx: Context): () => void {
  const service = new MemoryService(ctx)
  const proposals = new MemoryProposalService(ctx, service)
  const stopTools = registerMemoryTools(ctx, service, proposals)
  const stopRoute = registerMemoryProposalRoute(ctx, proposals)
  const stopManagementRoute = registerMemoryManagementRoute(ctx, service)
  const stopWorkHistoryGuidance = installWorkHistoryGuidance(ctx)
  const stopMemoryReminder = installMemoryReminder(ctx)
  const stopSessionEvents = ctx.on('session/event', (_session: unknown, event: unknown) => {
    if ((event as { type?: unknown } | undefined)?.type === 'user/message') void proposals.flushFeedback().catch(() => undefined)
  })
  const stopAgentCreated = ctx.on('agent/created', () => { void proposals.flushFeedback().catch(() => undefined); return undefined })
  void proposals.flushFeedback().catch(() => undefined)
  return () => {
    stopMemoryReminder()
    stopWorkHistoryGuidance()
    stopAgentCreated()
    stopSessionEvents()
    stopRoute()
    stopManagementRoute()
    stopTools()
    service.close()
  }
}
