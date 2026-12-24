import {
  ARCHIVED_SESSIONS_PATH,
  type ArchivedSessionsMutationRequest,
  type ArchivedSessionsMutationDto,
  type ArchivedSessionsPageDto,
  type ArchivedSessionsQueryDto,
} from '../../shared/archived-sessions.ts'
import { buildArchivedSessionsUrl, errorMessage } from './query.ts'

interface ApiEnvelope<T> {
  readonly ok?: boolean
  readonly value?: T
  readonly error?: unknown
}

async function parseEnvelope<T>(response: Response): Promise<T> {
  const envelope = await response.json().catch(() => null) as ApiEnvelope<T> | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) {
    throw new Error(errorMessage(envelope?.error ?? `HTTP ${response.status}`))
  }
  return envelope.value
}

export async function loadArchivedSessions(
  query: ArchivedSessionsQueryDto,
  signal?: AbortSignal,
  options: { refresh?: boolean; onPreview?: (page: ArchivedSessionsPageDto) => void } = {},
): Promise<ArchivedSessionsPageDto> {
  const init = { credentials: 'same-origin', signal } as const
  const url = buildArchivedSessionsUrl(query, { refresh: options.refresh, preview: !!options.onPreview })
  const page = await parseEnvelope<ArchivedSessionsPageDto>(await fetch(url, init))
  if (!page.loadingTitles) return page
  signal?.throwIfAborted()
  options.onPreview?.(page)
  // 第二次请求等待同一批标题补齐，不能再携带刷新参数
  return parseEnvelope<ArchivedSessionsPageDto>(await fetch(buildArchivedSessionsUrl(query), init))
}

export class ArchivedSessionsChangedError extends Error {}

export async function requestArchivedSessionsMutation(
  request: ArchivedSessionsMutationRequest,
): Promise<ArchivedSessionsMutationDto> {
  const response = await fetch(ARCHIVED_SESSIONS_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  })
  if (request.action === 'deleteAll' && response.status === 409) throw new ArchivedSessionsChangedError()
  return parseEnvelope<ArchivedSessionsMutationDto>(response)
}
