import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET } from './shared/advisor-contracts.ts'
import { installAdvisor } from './host/advisor/index.ts'
import { installReasoningSeed, resolveReasoningSeedEnabled } from './host/seed/reasoning-seed.ts'
import { ReasoningSeedSessionStore } from './host/seed/session-store.ts'
import { registerReasoningSeedModelRoutes, registerReasoningSeedRoutes } from './host/seed/routes.ts'

interface Volatile<T> { get(): T }

export interface Config {
  reasoningSeed?: Volatile<boolean>
  hidePluginReadme?: Volatile<boolean>
  advisorFeatureEnabled?: Volatile<boolean>
  advisorDefaultEnabled?: Volatile<boolean>
  advisorProvider?: Volatile<string>
  advisorModel?: Volatile<string>
  advisorReasoningEffort?: Volatile<string>
  advisorMaxTokens?: Volatile<number>
  advisorTimeoutMs?: Volatile<number>
  advisorMaxRetries?: Volatile<number>
  advisorContextTokenBudget?: Volatile<number>
  advisorSessionTokenBudget?: Volatile<number>
  advisorLanguage?: Volatile<'auto' | 'zh' | 'en' | 'ru'>
}

export interface ConfigInput {
  reasoningSeed?: boolean
  hidePluginReadme?: boolean
  advisorFeatureEnabled?: boolean
  advisorDefaultEnabled?: boolean
  advisorProvider?: string
  advisorModel?: string
  advisorReasoningEffort?: string
  advisorMaxTokens?: number
  advisorTimeoutMs?: number
  advisorMaxRetries?: number
  advisorContextTokenBudget?: number
  advisorSessionTokenBudget?: number
  advisorLanguage?: 'auto' | 'zh' | 'en' | 'ru'
}

export const Config: z<ConfigInput, Config> = z.object({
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
  advisorMaxTokens: z.number().min(256).max(32768).step(1).default(4096).volatile()
    .description('顾问单次回复的最大 token 数。'),
  advisorTimeoutMs: z.number().min(1000).max(540000).step(1).default(540000).volatile()
    .description('顾问单次咨询的总超时毫秒数。'),
  advisorMaxRetries: z.number().min(0).max(3).step(1).default(1).volatile()
    .description('顾问遇到临时错误时的最大追加重试次数。'),
  advisorContextTokenBudget: z.number().min(8000).max(1000000).step(1).default(100000).volatile()
    .description('转发给顾问的对话上下文预算。'),
  advisorSessionTokenBudget: z.number().min(0).max(10000000).step(1).default(ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET).volatile()
    .description('单个对话累计可消耗的顾问 token 上限；0 表示不限制。'),
  advisorLanguage: z.union([z.const('auto'), z.const('zh'), z.const('en'), z.const('ru')]).default('auto').volatile()
    .description('顾问评语语言；auto 跟随当前对话。'),
})

export const inject = ['webServer', 'llm', 'tools', 'systemPrompt']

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
}
