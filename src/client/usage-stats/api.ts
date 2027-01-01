import { USAGE_STATS_PATH, type UsageRange, type UsageStatsDto } from '../../shared/usage-stats.ts'

interface ApiEnvelope<T> {
  readonly ok?: boolean
  readonly value?: T
  readonly error?: unknown
}

export function usageStatsErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

export function buildUsageStatsUrl(range: UsageRange): string {
  return `${USAGE_STATS_PATH}?range=${range}`
}

export async function loadUsageStats(range: UsageRange, signal?: AbortSignal): Promise<UsageStatsDto> {
  const response = await fetch(buildUsageStatsUrl(range), { credentials: 'same-origin', signal })
  const envelope = await response.json().catch(() => null) as ApiEnvelope<UsageStatsDto> | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) {
    throw new Error(usageStatsErrorMessage(envelope?.error ?? `HTTP ${response.status}`))
  }
  return envelope.value
}
