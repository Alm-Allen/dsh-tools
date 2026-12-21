import { ROUTE_PREFIX } from '../compat.ts'

export const OPTIMIZER_PATH = `${ROUTE_PREFIX}/prompt-optimizer`
export const OPTIMIZER_FIELD = 'promptOptimizer'

// 多段正文中，选文 i 位于第 i 和 i + 1 段之间。空段标记首尾或相邻选文
export type OptimizerBody = string | string[]

export interface OptimizerRequest {
  sessionId: string
  draft: OptimizerBody
  quotes?: readonly string[]
}

export function isOptimizerRewrite(draft: OptimizerBody, value: unknown): value is OptimizerBody {
  const valid = (text: unknown) => typeof text === 'string' && !!text.trim() && !/[\uE100-\uE11D\uFFFC]/u.test(text)
  if (typeof draft === 'string') return valid(value)
  return Array.isArray(value) && value.length === draft.length
    && draft.every((part, i) => part ? valid(value[i]) : value[i] === '')
}

export interface OptimizerModel {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface OptimizerEfforts {
  provider: string
  model: string
  efforts: readonly { id: string; name: string }[]
  defaultEffort?: string
}

export function optimizerModelOf(value: unknown): OptimizerModel | undefined {
  if (typeof value !== 'object' || value === null || !('provider' in value) || !('model' in value)) return undefined
  const { provider, model } = value
  if (typeof provider !== 'string' || !provider.trim() || typeof model !== 'string' || !model.trim()) return undefined
  const effort = 'reasoningEffort' in value ? value.reasoningEffort : undefined
  return {
    provider: provider.trim(), model: model.trim(),
    ...(typeof effort === 'string' && effort !== '' ? { reasoningEffort: effort } : {}),
  }
}

export type OptimizerResponse =
  | { ok: true; text: OptimizerBody }
  | { ok: false; error: 'unconfigured' | 'unavailable' | 'effortUnavailable' | 'failed' | 'invalid' | 'forbidden' | 'timeout' }
