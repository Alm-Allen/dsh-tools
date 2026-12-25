import {
  ARCHIVED_SESSIONS_PATH,
  type ArchivedSessionDto,
  type ArchivedSessionsPageDto,
  type ArchivedSessionsQueryDto,
} from '../../shared/archived-sessions.ts'

/** 输入停止后到发出搜索请求之间的等待时长。 */
export const ARCHIVED_SESSIONS_SEARCH_DEBOUNCE_MS = 150

export function buildArchivedSessionsUrl(
  query: ArchivedSessionsQueryDto,
  options: { preview?: boolean; refresh?: boolean } = {},
): string {
  const searchParams = new URLSearchParams()
  if (options.preview) searchParams.set('preview', '1')
  if (options.refresh) searchParams.set('refresh', '1')
  if (query.keyword !== '') searchParams.set('keyword', query.keyword)
  if (query.workspaceId !== '') searchParams.set('workspaceId', query.workspaceId)
  searchParams.set('page', String(query.page))
  searchParams.set('pageSize', String(query.pageSize))
  searchParams.set('sort', query.sort)
  const encoded = searchParams.toString()
  return encoded === '' ? ARCHIVED_SESSIONS_PATH : `${ARCHIVED_SESSIONS_PATH}?${encoded}`
}

export function scheduleArchivedSessionsSearch(searchText: string, onSearch: () => void): () => void {
  const timer = setTimeout(onSearch, ARCHIVED_SESSIONS_SEARCH_DEBOUNCE_MS)
  return () => { clearTimeout(timer) }
}

export function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

/** 从当前页快照中剔除已经成功变更的会话，不等下一次网络回查才更新。 */
export function removeArchivedSessionsFromPage(
  page: ArchivedSessionsPageDto,
  removedIds: ReadonlySet<string>,
): ArchivedSessionsPageDto {
  const items = page.items.filter(item => !removedIds.has(item.sessionId))
  if (items.length === page.items.length) return page
  const removed = removedIds.size
  const total = Math.max(0, page.total - removed)
  const totalArchived = Math.max(0, page.totalArchived - removed)
  const pageCount = Math.max(1, Math.ceil(total / page.pageSize))
  return { ...page, items, total, totalArchived, pageCount, page: Math.min(page.page, pageCount) }
}
export interface ArchivedSessionsGroup {
  readonly key: string
  readonly title: string | null
  readonly items: readonly ArchivedSessionDto[]
}

/** 按工作区分组，保留服务端给出的顺序；同组内不再重复工作区名称。 */
export function groupArchivedSessionsByWorkspace(items: readonly ArchivedSessionDto[]): ArchivedSessionsGroup[] {
  const groupList: ArchivedSessionsGroup[] = []
  const groupByKey = new Map<string, { key: string; title: string | null; items: ArchivedSessionDto[] }>()
  for (const item of items) {
    const key = item.workspaceId ?? '__none__'
    let group = groupByKey.get(key)
    if (group === undefined) {
      group = { key, title: item.workspaceTitle, items: [] }
      groupByKey.set(key, group)
      groupList.push(group)
    }
    group.items.push(item)
  }
  return groupList
}
