import type { Context } from '@deepseek-ai/cordis'
import type { OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { MemoryService } from './service.ts'
import { registerMemoryTools } from './tools.ts'
import { registerMemoryManagementRoute } from './management.ts'
import { installWorkHistoryGuidance } from './work-history.ts'
import { installMemoryReminder, isMemoryReminderAgent, MEMORY_GUIDANCE } from './memory-reminder.ts'
import { installMemoryOverview } from './memory-overview.ts'
import { WorkHistoryCompressor } from './work-history-compression.ts'
import { registerMemoryProjectRegistration } from './registration.ts'
import type { MemoryProjectRegistrationPolicy } from '../../shared/memory-registration.ts'

export function installMemory(
  ctx: Context,
  researchModel?: () => OptimizerModel | undefined,
  registrationPolicy?: () => MemoryProjectRegistrationPolicy | undefined,
): () => void {
  const service = new MemoryService(ctx)
  const workHistoryCompressor = new WorkHistoryCompressor(ctx, service)
  const stopGuidance = ctx.systemPrompt.section({
    name: 'dsh-tools:memory', order: 10040,
    text: context => isMemoryReminderAgent({ session: context.session }) ? MEMORY_GUIDANCE : '',
  })
  const stopTools = registerMemoryTools(ctx, service, (projectKey, sessionId) => {
    workHistoryCompressor.queue(projectKey, sessionId)
  }, researchModel)
  const stopManagementRoute = registerMemoryManagementRoute(ctx, service)
  const stopWorkHistoryGuidance = installWorkHistoryGuidance(ctx)
  const stopMemoryReminder = installMemoryReminder(ctx)
  const stopMemoryOverview = installMemoryOverview(ctx, service)
  const stopRegistration = registerMemoryProjectRegistration(ctx, service, registrationPolicy)
  return () => {
    workHistoryCompressor.dispose()
    stopRegistration()
    stopMemoryOverview()
    stopMemoryReminder()
    stopWorkHistoryGuidance()
    stopGuidance()
    stopManagementRoute()
    stopTools()
    service.close()
  }
}
