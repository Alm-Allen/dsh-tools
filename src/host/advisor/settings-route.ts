import type { Context } from '@deepseek-ai/cordis'
import type { OptimizerEfforts } from '../../shared/prompt-optimizer.ts'
import { ADVISOR_SETTINGS_PATH, advisorModelSelectionOf, type AdvisorModelSelection } from '../../shared/advisor-settings.ts'
import { sendJson } from '../route-http.ts'

interface AdvisorLlmLike {
  isModelInCatalog?(provider: string, model: string): Promise<boolean>
  resolveModelInfo?(provider: string, model: string): Promise<{
    reasoning?: { efforts?: readonly { id: string; name: string }[]; defaultEffort?: string }
  }>
}

export interface AdvisorRouteConfig {
  readonly advisorModelRoute?: unknown
  readonly advisorModel?: unknown
  readonly advisorProvider?: unknown
  readonly advisorReasoningEffort?: unknown
}

function configValue(input: unknown): unknown {
  return typeof input === 'object' && input !== null && 'get' in input && typeof (input as { get?: unknown }).get === 'function'
    ? (input as { get: () => unknown }).get()
    : input
}

export function advisorSelectionFromConfig(config: AdvisorRouteConfig): AdvisorModelSelection | undefined {
  const objectRoute = advisorModelSelectionOf(configValue(config.advisorModelRoute)) ?? advisorModelSelectionOf(configValue(config.advisorModel))
  if (objectRoute !== undefined) return objectRoute
  const legacy = advisorModelSelectionOf({
    provider: configValue(config.advisorProvider),
    model: configValue(config.advisorModel),
  })
  if (legacy === undefined) return undefined
  const effort = String(configValue(config.advisorReasoningEffort) ?? '').trim()
  return effort !== '' && effort !== 'auto' ? { ...legacy, reasoningEffort: effort } : legacy
}

/** 只读路由：给插件配置页的顾问模型/思考强度选择器读取模型档位元数据。 */
export function registerAdvisorSettingsRoute(
  ctx: Pick<Context, 'webServer'> & { readonly llm: AdvisorLlmLike },
  config: AdvisorRouteConfig,
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: ADVISOR_SETTINGS_PATH,
    async handler(request, response) {
      if (request.method !== 'GET') {
        sendJson(response, 405, { ok: false, error: 'invalid' })
        return
      }
      const url = new URL(request.url ?? '/', 'http://dsh.local')
      const providerParam = request.method === 'GET' ? url.searchParams.get('provider') : null
      const modelParam = request.method === 'GET' ? url.searchParams.get('model') : null
      const selection = providerParam !== null && modelParam !== null
        ? advisorModelSelectionOf({ provider: providerParam, model: modelParam })
        : advisorSelectionFromConfig(config)
      if (selection === undefined) {
        sendJson(response, 200, { ok: true, value: null })
        return
      }
      try {
        const isModelInCatalog = ctx.llm.isModelInCatalog
        const resolveModelInfo = ctx.llm.resolveModelInfo
        if (!isModelInCatalog || !resolveModelInfo) {
          sendJson(response, 200, { ok: true, value: null })
          return
        }
        if (!await isModelInCatalog.call(ctx.llm, selection.provider, selection.model)) {
          sendJson(response, 409, { ok: false, error: 'unavailable' })
          return
        }
        const info = await resolveModelInfo.call(ctx.llm, selection.provider, selection.model)
        const efforts: OptimizerEfforts = {
          provider: selection.provider,
          model: selection.model,
          efforts: (info.reasoning?.efforts ?? []).map(({ id, name }) => ({ id, name })),
          ...(info.reasoning?.defaultEffort === undefined ? {} : { defaultEffort: info.reasoning.defaultEffort }),
        }
        sendJson(response, 200, { ok: true, value: efforts })
      } catch (error) {
        sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    },
  })
}
