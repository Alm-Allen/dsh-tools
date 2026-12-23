import { ROUTE_PREFIX } from '../compat.ts'
import { optimizerModelOf, type OptimizerModel } from './prompt-optimizer.ts'

export const ADVISOR_SETTINGS_PATH = `${ROUTE_PREFIX}/advisor/settings`
/** 旧版拆开的 advisorProvider / advisorReasoningEffort 仍可读，插件页统一写 advisorModel 路由对象 */
export const ADVISOR_MODEL_FIELD = 'advisorModel'
export const ADVISOR_MODEL_ROUTE_FIELD = 'advisorModelRoute'

export type AdvisorModelSelection = OptimizerModel

export function advisorModelSelectionOf(value: unknown): AdvisorModelSelection | undefined {
  return optimizerModelOf(value)
}
