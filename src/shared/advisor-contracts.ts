export const CONSULT_ADVISOR_TOOL_NAME = 'consult_advisor'
export const ADVISOR_STATE_PATH = '/api/dsh-tools/advisor/state'
/**
 * 默认预算 9 分钟：PTC 外层硬顶 600 秒，留 60 秒收尾，避免顾问返回时
 * 被外层取消。
 */
export const ADVISOR_DEFAULT_TIMEOUT_MS = 540_000
export const ADVISOR_TOOL_TIMEOUT_MS = 600_000
export const ADVISOR_DEFAULT_MAX_TOKENS = 4_096
export const ADVISOR_DEFAULT_CONTEXT_TOKENS = 100_000
export const ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET = 1_000_000

export type AdvisorFocus = 'plan' | 'stuck' | 'direction' | 'completion' | 'other'
export interface AdvisorRoute {
  provider: string
  model: string
  reasoningEffort?: string
}
export interface AdvisorLimits {
  maxTokens: number
  timeoutMs: number
  maxRetries: number
  contextTokenBudget: number
  sessionTokenBudget: number
}
export interface AdvisorUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  calls: number
}
export interface AdvisorStateDto {
  sessionId: string
  enabled: boolean
  selection: AdvisorRoute | null
  defaultSelection: AdvisorRoute | null
  limits: AdvisorLimits
  usage: AdvisorUsage
  /** Newest consultations first; the panel uses these as its expandable history. */
  consultations: AdvisorConsultation[]
  /** The consultation currently waiting on the advisor model, if any. */
  activeConsultation: AdvisorActiveConsultation | null
}
export type AdvisorResultStatus = 'ok' | 'truncated' | 'declined' | 'empty-output' | 'disabled' | 'unconfigured' | 'unavailable' | 'cancelled' | 'budget-exhausted'
export interface AdvisorTokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}
export interface AdvisorConsultation {
  id: string
  startedAt: number
  finishedAt: number
  status: AdvisorResultStatus
  question: string
  focus?: AdvisorFocus
  advice: string
  detail?: string
  advisor?: AdvisorRoute
  usage?: AdvisorTokenUsage
}
export interface AdvisorActiveConsultation {
  id: string
  startedAt: number
  question: string
  focus?: AdvisorFocus
}
export interface AdvisorResult {
  status: AdvisorResultStatus
  advice: string
  advisor?: AdvisorRoute
  usage?: AdvisorTokenUsage
  omittedMessages?: number
  detail?: string
}
