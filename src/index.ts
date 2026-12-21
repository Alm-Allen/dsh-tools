import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { installAdvisor } from './host/advisor/index.ts'
import { registerPromptOptimizer } from './host/prompt-optimizer.ts'
import type { OptimizerModel } from './shared/prompt-optimizer.ts'
import { installReasoningSeed, resolveReasoningSeedEnabled } from './host/seed/reasoning-seed.ts'
import { ReasoningSeedSessionStore } from './host/seed/session-store.ts'
import { registerReasoningSeedModelRoutes, registerReasoningSeedRoutes } from './host/seed/routes.ts'
import { installGitBashTakeover } from './host/git-bash-takeover.ts'

interface Volatile<T> { get(): T }

export interface Config {
  promptOptimizer?: Volatile<OptimizerModel>
  reasoningSeed?: Volatile<boolean>
  hidePluginReadme?: Volatile<boolean>
  advisorFeatureEnabled?: Volatile<boolean>
  advisorDefaultEnabled?: Volatile<boolean>
  advisorProvider?: Volatile<string>
  advisorModel?: Volatile<string>
  advisorReasoningEffort?: Volatile<string>
  advisorTimeoutMs?: Volatile<number>
  advisorMaxRetries?: Volatile<number>
  advisorLanguage?: Volatile<'auto' | 'zh' | 'en' | 'ru'>
  gitBashShellTakeover?: Volatile<boolean>
  gitBashPath?: Volatile<string>
}

export interface ConfigInput {
  promptOptimizer?: OptimizerModel
  reasoningSeed?: boolean
  hidePluginReadme?: boolean
  advisorFeatureEnabled?: boolean
  advisorDefaultEnabled?: boolean
  advisorProvider?: string
  advisorModel?: string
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
  reasoningSeed: z.boolean().default(false).volatile()
    .description('新 Session 默认开启精简思考；每个 Session 可在模型菜单覆盖。默认关闭。'),
  hidePluginReadme: z.boolean().default(true).volatile()
    .description('在插件管理页隐藏所有插件的 README / 详细介绍；默认开启。'),
  advisorFeatureEnabled: z.boolean().default(true).volatile()
    .description('启用本插件的顾问工具；关闭后重载插件生效。'),
  advisorDefaultEnabled: z.boolean().default(false).volatile()
    .description('新 Session 默认开启顾问；每个 Session 可在模型菜单覆盖。默认关闭。'),
  advisorProvider: z.string().default('').volatile()
    .description('新对话的默认顾问 provider。'),
  advisorModel: z.string().default('').volatile()
    .description('新对话的默认顾问模型。'),
  advisorReasoningEffort: z.string().default('auto').volatile()
    .description('顾问推理强度；auto 使用模型默认值。'),
  advisorTimeoutMs: z.number().min(1000).max(540000).step(1).default(540000).volatile()
    .description('顾问单次咨询的总超时毫秒数。'),
  advisorMaxRetries: z.number().min(0).max(3).step(1).default(1).volatile()
    .description('顾问遇到临时错误时的最大追加重试次数。'),
  advisorLanguage: z.union([z.const('auto'), z.const('zh'), z.const('en'), z.const('ru')]).default('auto').volatile()
    .description('顾问评语语言；auto 跟随当前对话。'),
  gitBashShellTakeover: z.boolean().default(true).volatile()
    .description('Windows 且检测到 Git Bash 时，主 Agent 在 danger-full-access 会话中使用 Git Bash 的 bash 工具替代 pwsh；默认开启。'),
  gitBashPath: z.string().default('').volatile()
    .description('Git Bash 的 bash.exe 绝对路径；留空时自动检测 Git for Windows，不会使用 System32 的 WSL bash。'),
})

export const inject = ['webServer', 'llm', 'tools', 'systemPrompt', 'sessions', 'sessionQuery']

export function apply(ctx: Context, config: Config): void {
  const seedSessions = new ReasoningSeedSessionStore()
  void seedSessions.hydrate().catch(() => undefined)
  const seedDefault = (): boolean => resolveReasoningSeedEnabled(config)

  ctx.effect(() => installReasoningSeed(ctx, {
    enabled: (sessionId) => seedSessions.enabledAsync(sessionId, seedDefault()),
    allowModel: (model) => seedSessions.modelEnabledAsync(model),
  }), 'dsh-tools: reasoning seed')

  ctx.effect(() => registerReasoningSeedRoutes(ctx, seedSessions, seedDefault), 'dsh-tools: reasoning seed routes')
  ctx.effect(() => registerReasoningSeedModelRoutes(ctx, seedSessions, ctx.llm), 'dsh-tools: reasoning seed model routes')
  ctx.effect(() => installAdvisor(ctx, config), 'dsh-tools: advisor')
  ctx.effect(() => registerPromptOptimizer(ctx, () => config.promptOptimizer?.get()), 'dsh-tools: prompt optimizer')
  ctx.inject(['subprocess', 'sandboxPolicy', 'shellEnv', 'workingDirectory'], (scope) => {
    scope.effect(() => installGitBashTakeover(scope, config), 'dsh-tools: git bash takeover')
  })
}
