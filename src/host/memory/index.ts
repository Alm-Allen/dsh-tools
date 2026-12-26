import type { Context } from '@deepseek-ai/cordis'
import { optimizerModelOf, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { MemoryService } from './service.ts'
import { registerMemoryTools } from './tools.ts'
import { registerMemoryManagementRoute } from './management.ts'
import { installWorkHistoryGuidance } from './work-history.ts'
import { installMemoryReminder, isMemoryReminderAgent, MEMORY_GUIDANCE } from './memory-reminder.ts'
import { installMemoryOverview } from './memory-overview.ts'
import { WorkHistoryCompressor } from './work-history-compression.ts'
import { registerMemoryProjectRegistration } from './registration.ts'
import type { MemoryProjectRegistrationPolicy } from '../../shared/memory-registration.ts'
import { installMemoryMaintenance } from './memory-maintenance.ts'

interface MemoryHostConfig {
  memoryRuntimeContextEnabled?: { get(): boolean }
  memoryResearchEnabled?: { get(): boolean }
  memoryResearchOnStart?: { get(): boolean }
  memoryResearchModelRoute?: { get(): OptimizerModel }
  memoryProjectRegistrationPolicy?: { get(): MemoryProjectRegistrationPolicy }
  memoryMaintenanceEnabled?: { get(): boolean }
  memoryMaintenanceModelRoute?: { get(): OptimizerModel }
}

export function installMemory(ctx: Context, config: MemoryHostConfig = {}): () => void {
  const periodicReminderEnabled = () => config.memoryRuntimeContextEnabled?.get() !== false
  const researchModel = () => config.memoryResearchEnabled?.get() === true
    ? optimizerModelOf(config.memoryResearchModelRoute?.get()) : undefined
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
  const stopWorkHistoryGuidance = installWorkHistoryGuidance(ctx, periodicReminderEnabled)
  const stopMemoryReminder = installMemoryReminder(ctx, periodicReminderEnabled)
  const stopMemoryOverview = installMemoryOverview(ctx, service, () => config.memoryResearchOnStart?.get() === true ? researchModel() : undefined)
  const stopRegistration = registerMemoryProjectRegistration(ctx, service, () => config.memoryProjectRegistrationPolicy?.get())
  const stopMaintenance = installMemoryMaintenance(ctx, service, {
    enabled: () => config.memoryMaintenanceEnabled?.get() === true,
    model: () => config.memoryMaintenanceModelRoute?.get(),
    policy: () => config.memoryProjectRegistrationPolicy?.get(),
  })
  return () => {
    stopMaintenance()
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
