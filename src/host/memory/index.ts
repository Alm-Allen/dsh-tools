import type { Context } from '@deepseek-ai/cordis'
import { MemoryService } from './service.ts'
import { MemoryProposalService, registerMemoryProposalRoute } from './proposals.ts'
import { registerMemoryTools } from './tools.ts'
import { registerMemoryManagementRoute } from './management.ts'
import { installWorkHistoryGuidance } from './work-history.ts'
import { installMemoryReminder } from './memory-reminder.ts'
import { installMemoryOverview } from './memory-overview.ts'
import { WorkHistoryCompressor } from './work-history-compression.ts'

export function installMemory(ctx: Context): () => void {
  const service = new MemoryService(ctx)
  const workHistoryCompressor = new WorkHistoryCompressor(ctx, service)
  const proposals = new MemoryProposalService(service)
  const stopTools = registerMemoryTools(ctx, service, proposals, (projectKey, sessionId) => { workHistoryCompressor.queue(projectKey, sessionId) })
  const stopRoute = registerMemoryProposalRoute(ctx, proposals)
  const stopManagementRoute = registerMemoryManagementRoute(ctx, service)
  const stopWorkHistoryGuidance = installWorkHistoryGuidance(ctx)
  const stopMemoryReminder = installMemoryReminder(ctx)
  const stopMemoryOverview = installMemoryOverview(ctx, service)
  return () => {
    workHistoryCompressor.dispose()
    stopMemoryOverview()
    stopMemoryReminder()
    stopWorkHistoryGuidance()
    stopRoute()
    stopManagementRoute()
    stopTools()
    service.close()
  }
}
