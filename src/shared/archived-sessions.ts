import { ROUTE_PREFIX } from '../compat.ts'

export const ARCHIVED_SESSIONS_PATH = `${ROUTE_PREFIX}/archived-sessions`
export const ARCHIVED_SESSIONS_DEFAULT_PAGE_SIZE = 20
export const ARCHIVED_SESSIONS_MAX_PAGE_SIZE = 100
export const ARCHIVED_SESSIONS_MAX_SELECTION = 500
export const ARCHIVED_SESSIONS_NO_WORKSPACE = '__none__'

export const ARCHIVED_SESSIONS_SORTS = ['updated-desc', 'updated-asc', 'created-desc', 'created-asc', 'name-asc'] as const
export type ArchivedSessionsSort = (typeof ARCHIVED_SESSIONS_SORTS)[number]

export interface ArchivedSessionsQueryDto {
  readonly keyword: string
  readonly workspaceId: string
  readonly page: number
  readonly pageSize: number
  readonly sort: ArchivedSessionsSort
}

export interface ArchivedSessionDto {
  readonly sessionId: string
  readonly name: string | null
  readonly titleReadFailed?: boolean
  readonly workspaceId: string | null
  readonly workspaceTitle: string | null
  readonly cwd: string | null
  readonly createdAt: number | null
  readonly updatedAt: number | null
  readonly available: boolean
}

export interface ArchivedSessionsWorkspaceDto {
  readonly id: string
  readonly title: string
  readonly path: string
}

export interface ArchivedSessionsPageDto {
  readonly loadingTitles?: boolean
  readonly incompleteTitles?: boolean
  readonly items: readonly ArchivedSessionDto[]
  readonly total: number
  readonly totalArchived: number
  readonly archiveVersion: string
  readonly page: number
  readonly pageSize: number
  readonly pageCount: number
  readonly workspaces: readonly ArchivedSessionsWorkspaceDto[]
}

export type ArchivedSessionsMutationRequest =
  | { readonly action: 'restore' | 'delete'; readonly sessionIds: readonly string[] }
  | { readonly action: 'deleteAll'; readonly archiveVersion: string; readonly totalArchived: number }

export type ArchivedSessionsMutationAction = ArchivedSessionsMutationRequest['action']

export interface ArchivedSessionMutationResultDto {
  readonly sessionId: string
  readonly ok: boolean
  readonly error?: string
  readonly warning?: string
}

export interface ArchivedSessionsMutationDto {
  readonly action: ArchivedSessionsMutationAction
  readonly results: readonly ArchivedSessionMutationResultDto[]
  readonly succeeded: number
  readonly failed: number
}

export const EMPTY_ARCHIVED_SESSIONS_QUERY: ArchivedSessionsQueryDto = {
  keyword: '',
  workspaceId: '',
  page: 1,
  pageSize: ARCHIVED_SESSIONS_DEFAULT_PAGE_SIZE,
  sort: 'updated-desc',
}
