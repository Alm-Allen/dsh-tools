import { ROUTE_PREFIX } from '../compat.ts'

export const USAGE_STATS_PATH = `${ROUTE_PREFIX}/usage-stats`

export type UsageRange = '24h' | '7d' | '30d'

export interface UsageBucket {
  readonly index: number
  readonly provider: string
  readonly model: string
  readonly requests: number
  readonly durationMs: number
  readonly input: number
  readonly hit: number
  readonly output: number
  readonly reported: number
}

export interface UsageStatsDto {
  readonly labels: readonly string[]
  readonly buckets: readonly UsageBucket[]
}

export const USAGE_STATS_RANGES: readonly UsageRange[] = ['24h', '7d', '30d']

export function isUsageRange(value: unknown): value is UsageRange {
  return value === '24h' || value === '7d' || value === '30d'
}
