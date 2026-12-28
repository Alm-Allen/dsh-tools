import type { Context } from '@deepseek-ai/cordis'
import { WORK_HISTORY_TOOL_NAME } from '../../shared/memory-contracts.ts'
import { MEMORY_REGISTER_PROJECTS_TOOL_NAME } from '../../shared/memory-registration.ts'
import { optimizerModelOf, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import { MemoryService } from './service.ts'
import { MEMORY_TOOL_NAMES, registerMemoryTools } from './tools.ts'
import { registerMemoryManagementRoute } from './management.ts'
import { installWorkHistoryGuidance } from './work-history.ts'
import { installMemoryReminder, isMemoryReminderAgent, MEMORY_GUIDANCE } from './memory-reminder.ts'
import { installMemoryOverview } from './memory-overview.ts'
import { WorkHistoryCompressor } from './work-history-compression.ts'
import { registerMemoryProjectRegistration } from './registration.ts'
import { installMemoryMaintenance } from './memory-maintenance.ts'
import { isMemoryModeAgent } from './mode.ts'

interface MemoryHostConfig {
  memoryRuntimeContextEnabled?: { get(): boolean }
  memoryResearchOnStart?: { get(): boolean }
  memoryModelRoute?: { get(): OptimizerModel }
  memoryResearchModelRoute?: { get(): OptimizerModel }
  memoryMaintenanceEnabled?: { get(): boolean }
  memoryMaintenanceModelRoute?: { get(): OptimizerModel }
}

export function installMemory(ctx: Context, config: MemoryHostConfig = {}): () => void {
  const periodicReminderEnabled = () => config.memoryRuntimeContextEnabled?.get() !== false
  const configuredModel = () => optimizerModelOf(config.memoryModelRoute?.get())
    ?? optimizerModelOf(config.memoryResearchModelRoute?.get())
    ?? optimizerModelOf(config.memoryMaintenanceModelRoute?.get())
  const service = new MemoryService(ctx)
  const workHistoryCompressor = new WorkHistoryCompressor(ctx, service, { model: configuredModel })
  const stopGuidance = ctx.systemPrompt.section({
    name: 'dsh-tools:memory', order: 10040,
    text: context => isMemoryReminderAgent(context.scope ?? { session: context.session }) ? MEMORY_GUIDANCE : '',
  })
  const stopTools = registerMemoryTools(ctx, service, (projectKey, sessionId) => {
    workHistoryCompressor.queue(projectKey, sessionId)
  }, configuredModel)
  const memoryToolNameSet = new Set<string>([
    ...Object.values(MEMORY_TOOL_NAMES),
    WORK_HISTORY_TOOL_NAME,
    MEMORY_REGISTER_PROJECTS_TOOL_NAME,
  ])
  const stopToolGuard = ctx.tools.guard((execution) => {
    if (!memoryToolNameSet.has(execution.name)) return undefined
    if (isMemoryModeAgent(execution.agent)) return undefined
    return '项目记忆仅在标准模式和 PTC 模式下可用。'
  })
  const stopManagementRoute = registerMemoryManagementRoute(ctx, service)
  const stopWorkHistoryGuidance = installWorkHistoryGuidance(ctx, periodicReminderEnabled)
  const stopMemoryReminder = installMemoryReminder(ctx, periodicReminderEnabled)
  const stopMemoryOverview = installMemoryOverview(ctx, service, () => config.memoryResearchOnStart?.get() !== false ? { model: configuredModel() } : undefined)
  const stopRegistration = registerMemoryProjectRegistration(ctx, service)
  const stopMaintenance = installMemoryMaintenance(ctx, service, {
    enabled: () => config.memoryMaintenanceEnabled?.get() !== false,
    model: configuredModel,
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
    stopToolGuard()
    stopTools()
    service.close()
  }
}
