import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { installAdvisor } from './host/advisor/index.ts'
import { installAutoCompaction } from './host/auto-compaction.ts'
import { registerPromptOptimizer } from './host/prompt-optimizer.ts'
import type { OptimizerModel } from './shared/prompt-optimizer.ts'
import { installReasoningSeed, resolveReasoningSeedEnabled } from './host/seed/reasoning-seed.ts'
import { ReasoningSeedSessionStore } from './host/seed/session-store.ts'
import { registerReasoningSeedModelRoutes, registerReasoningSeedRoutes } from './host/seed/routes.ts'
import { registerArchivedSessionsRoutes } from './host/archived-sessions.ts'
import { installGitBashTakeover } from './host/git-bash-takeover.ts'
import { installMemory } from './host/memory/index.ts'
import type { MemoryProjectRegistrationPolicy } from './shared/memory-registration.ts'

interface Volatile<T> { get(): T }

export interface Config {
  promptOptimizer?: Volatile<OptimizerModel>
  memoryRuntimeContextEnabled?: Volatile<boolean>
  memoryResearchEnabled?: Volatile<boolean>
  memoryResearchOnStart?: Volatile<boolean>
  memoryResearchModelRoute?: Volatile<OptimizerModel>
  memoryProjectRegistrationPolicy?: Volatile<MemoryProjectRegistrationPolicy>
  memoryMaintenanceEnabled?: Volatile<boolean>
  memoryMaintenanceModelRoute?: Volatile<OptimizerModel>
  reasoningSeed?: Volatile<boolean>
  autoCompaction?: Volatile<boolean>
  windowNotifications?: Volatile<'off' | 'unfocused' | 'always'>
  turnNotifications?: Volatile<boolean>
  interactionNotifications?: Volatile<boolean>
  hidePluginReadme?: Volatile<boolean>
  advisorFeatureEnabled?: Volatile<boolean>
  advisorDefaultEnabled?: Volatile<boolean>
  advisorProvider?: Volatile<string>
  advisorModelRoute?: Volatile<OptimizerModel>
  advisorReasoningEffort?: Volatile<string>
  advisorTimeoutMs?: Volatile<number>
  advisorMaxRetries?: Volatile<number>
  advisorLanguage?: Volatile<'auto' | 'zh' | 'en' | 'ru'>
  gitBashShellTakeover?: Volatile<boolean>
  gitBashPath?: Volatile<string>
}

export interface ConfigInput {
  promptOptimizer?: OptimizerModel
  memoryRuntimeContextEnabled?: boolean
  memoryResearchEnabled?: boolean
  memoryResearchOnStart?: boolean
  memoryResearchModelRoute?: OptimizerModel
  memoryProjectRegistrationPolicy?: MemoryProjectRegistrationPolicy
  memoryMaintenanceEnabled?: boolean
  memoryMaintenanceModelRoute?: OptimizerModel
  reasoningSeed?: boolean
  autoCompaction?: boolean
  windowNotifications?: 'off' | 'unfocused' | 'always'
  turnNotifications?: boolean
  interactionNotifications?: boolean
  hidePluginReadme?: boolean
  advisorFeatureEnabled?: boolean
  advisorDefaultEnabled?: boolean
  advisorProvider?: string
  advisorModelRoute?: OptimizerModel
  advisorReasoningEffort?: string
  advisorTimeoutMs?: number
  advisorMaxRetries?: number
  advisorLanguage?: 'auto' | 'zh' | 'en' | 'ru'
  gitBashShellTakeover?: boolean
  gitBashPath?: string
}

export const Config: z<ConfigInput, Config> = z.object({
  promptOptimizer: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string() })
    .default({ provider: '', model: '' }).volatile()
    .description('提示词优化专用供应商、模型和思考强度；未选择模型时不调用，未指定强度时使用模型默认值。'),
  memoryRuntimeContextEnabled: z.boolean().default(true).volatile()
    .description('启用每 50 步的项目记忆回顾和每 30 步的工作历史提醒。关闭只停止这两类周期提示，不影响系统指引、首轮概览或新会话自动检索。默认开启。'),
  memoryResearchEnabled: z.boolean().default(false).volatile()
    .description('启用 Deep Research 后，记忆搜索使用指定模型。未指定模型时仍在本地搜索。'),
  memoryResearchOnStart: z.boolean().default(false).volatile()
    .description('主会话首轮用用户消息自动检索当前项目记忆，需先启用 Deep Research 并选择模型。'),
  memoryResearchModelRoute: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string() })
    .default({ provider: '', model: '' }).volatile()
    .description('Deep Research 专用供应商、模型和思考强度；不跟随当前会话。指定模型不可用时退回本地搜索。'),
  memoryProjectRegistrationPolicy: z.union([z.const('ask'), z.const('auto'), z.const('disabled')]).default('ask').volatile()
    .description('AI 登记子项目时，默认在铃铛中询问（ask）。也可自动登记（auto）或禁止新增（disabled），不影响已有项目。'),
  memoryMaintenanceEnabled: z.boolean().default(false).volatile()
    .description('启用项目记忆自主维护：后台判断直接子目录是否为独立项目，并安排记忆维护。默认关闭。'),
  memoryMaintenanceModelRoute: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string() })
    .default({ provider: '', model: '' }).volatile()
    .description('项目记忆自主维护专用供应商、模型和思考强度；不跟随当前会话，未选择时不调用模型。'),
  reasoningSeed: z.boolean().default(false).volatile()
    .description('新 Session 默认开启精简思考；每个 Session 可在模型菜单覆盖。默认关闭。'),
  autoCompaction: z.boolean().default(false).volatile()
    .description('覆盖各预设的 DSH 自动上下文压缩设置；默认关闭，仍可使用 /compact 手动压缩。'),
  windowNotifications: z.union([z.const('off'), z.const('unfocused'), z.const('always')]).default('always').volatile()
    .description('会话等待操作或任务结束时显示系统通知。'),
  turnNotifications: z.boolean().default(true).volatile().description('其他会话完成、出错或中断时，在铃铛中提醒。'),
  interactionNotifications: z.boolean().default(true).volatile().description('其他会话等待回答、审批或确认计划时，在铃铛中提醒，处理后自动移除。'),
  hidePluginReadme: z.boolean().default(true).volatile()
    .description('在插件管理页隐藏所有插件的 README / 详细介绍；默认开启。'),
  advisorFeatureEnabled: z.boolean().default(true).volatile()
    .description('启用本插件的顾问工具；关闭后重载插件生效。'),
  advisorDefaultEnabled: z.boolean().default(false).volatile()
    .description('新 Session 默认开启顾问；每个 Session 可在模型菜单的顾问开关覆盖。默认关闭。'),
  advisorProvider: z.string().default('').volatile()
    .description('旧版默认顾问 provider，仅作兼容回退；请使用插件配置页的 advisorModelRoute。'),
  advisorModel: z.string().default('').volatile()
    .description('旧版顾问模型字段，仅作字符串兼容回退；请使用插件配置页的 advisorModelRoute。'),
  advisorModelRoute: z.object({ provider: z.string(), model: z.string(), reasoningEffort: z.string() })
    .default({ provider: '', model: '' }).volatile()
    .description('插件配置页选择的顾问模型与思考强度，所有会话共用。'),
  advisorReasoningEffort: z.string().default('auto').volatile()
    .description('旧版顾问推理强度兼容字段；auto 使用模型默认值，请使用 advisorModelRoute.reasoningEffort。'),
  advisorTimeoutMs: z.number().min(1000).max(540000).step(1).default(540000).volatile()
    .description('顾问单次咨询的总超时毫秒数。'),
  advisorMaxRetries: z.number().min(0).max(3).step(1).default(1).volatile()
    .description('顾问遇到临时错误时的最大追加重试次数。'),
  advisorLanguage: z.union([z.const('auto'), z.const('zh'), z.const('en'), z.const('ru')]).default('auto').volatile()
    .description('顾问评语语言；auto 跟随当前对话。'),
  gitBashShellTakeover: z.boolean().default(true).volatile()
    .description('Windows 检测到 Git Bash 时，主 Agent 和专用顾问各自在完全权限会话中用 bash 替代 pwsh；默认开启。'),
  gitBashPath: z.string().default('').volatile()
    .description('Git Bash 的 bash.exe 绝对路径；留空时自动检测 Git for Windows，不会使用 System32 的 WSL bash。'),
})

export const inject = ['webServer', 'llm', 'tools', 'systemPrompt', 'sessions', 'sessionQuery']

export function apply(ctx: Context, config: Config): void {
  const seedSessions = new ReasoningSeedSessionStore()
  void seedSessions.hydrate().catch(() => undefined)
  const seedDefault = (): boolean => resolveReasoningSeedEnabled(config)

  ctx.effect(() => installAutoCompaction(ctx, () => config.autoCompaction?.get() ?? false), 'dsh-tools: auto compaction')

  ctx.effect(() => installReasoningSeed(ctx, {
    enabled: (sessionId) => seedSessions.enabledAsync(sessionId, seedDefault()),
    allowModel: (model) => seedSessions.modelEnabledAsync(model),
  }), 'dsh-tools: reasoning seed')

  ctx.effect(() => registerReasoningSeedRoutes(ctx, seedSessions, seedDefault), 'dsh-tools: reasoning seed routes')
  ctx.effect(() => registerReasoningSeedModelRoutes(ctx, seedSessions, ctx.llm), 'dsh-tools: reasoning seed model routes')
  ctx.effect(() => installAdvisor(ctx, config), 'dsh-tools: advisor')
  ctx.effect(() => installMemory(ctx, config), 'dsh-tools: project memory')
  ctx.effect(() => registerPromptOptimizer(ctx, () => config.promptOptimizer?.get()), 'dsh-tools: prompt optimizer')
  ctx.effect(() => registerArchivedSessionsRoutes(ctx), 'dsh-tools: archived sessions routes')
  ctx.inject(['subprocess', 'sandboxPolicy', 'shellEnv', 'workingDirectory'], (scope) => {
    scope.effect(() => installGitBashTakeover(scope, config), 'dsh-tools: git bash takeover')
  })
}
