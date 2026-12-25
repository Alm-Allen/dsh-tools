import { hash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { scheduler } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { SessionId, type SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import {
  ARCHIVED_SESSIONS_MAX_PAGE_SIZE,
  ARCHIVED_SESSIONS_MAX_SELECTION,
  ARCHIVED_SESSIONS_NO_WORKSPACE,
  ARCHIVED_SESSIONS_PATH,
  ARCHIVED_SESSIONS_SORTS,
  ARCHIVED_SESSIONS_DEFAULT_PAGE_SIZE,
  type ArchivedSessionDto,
  type ArchivedSessionMutationResultDto,
  type ArchivedSessionsMutationAction,
  type ArchivedSessionsMutationDto,
  type ArchivedSessionsPageDto,
  type ArchivedSessionsQueryDto,
  type ArchivedSessionsSort,
  type ArchivedSessionsWorkspaceDto,
} from '../shared/archived-sessions.ts'
import { isSameOriginMutation } from './same-origin.ts'
import { readRequestJsonObject, sendJson } from './route-http.ts'

const archiveProjectionKeys = ['title', 'sessionListMetadata'] as const
const archiveNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const ARCHIVE_CACHE_TTL_MS = 5 * 60_000

export interface ArchivedSessionsWorkspaceLike {
  readonly id: string
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly string[]
  getSessionHeaders(): readonly SessionHeader[]
  detachSession(sessionId: string): Promise<void>
}

export interface ArchivedSessionsRegistryLike {
  readonly archivedSessionIds: readonly string[]
  list(): readonly ArchivedSessionsWorkspaceLike[]
  unarchiveSession(sessionId: string): Promise<void>
}

export interface ArchivedSessionDeletionReservationLike {
  delete(): Promise<void>
  release(): Promise<void>
}

export interface ArchivedSessionsPersistenceLike {
  capabilities(): { readonly delete: boolean }
  reserveDeletion(sessionId: string): Promise<ArchivedSessionDeletionReservationLike>
}

export interface ArchivedSessionsServices {
  readonly sessionQuery?: Pick<Context['sessionQuery'], 'listSessions' | 'readTitleSnapshots'>
  readonly sessionProjections?: Pick<Context['sessionProjections'], 'getProjections' | 'getProjectionsFromCache'>
  readonly workspaceRegistry?: ArchivedSessionsRegistryLike
  readonly sessionPersistence?: ArchivedSessionsPersistenceLike
  readonly sessions?: Pick<Context['sessions'], 'get'>
  readonly releaseSession?: (sessionId: string) => Promise<void>
  readonly notifySessionRemoved?: (sessionId: string) => void
}

export class ArchivedSessionsQueryError extends Error {}

function readPositiveInteger(searchParams: URLSearchParams, name: string, fallback: number, max: number): number {
  const raw = searchParams.get(name)
  if (raw === null || raw === '') return fallback
  if (!/^\d+$/.test(raw)) throw new ArchivedSessionsQueryError(`${name} must be a positive integer.`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new ArchivedSessionsQueryError(`${name} must be an integer between 1 and ${max}.`)
  }
  return value
}

export function parseArchivedSessionsQuery(searchParams: URLSearchParams): ArchivedSessionsQueryDto {
  const keyword = (searchParams.get('keyword') ?? '').trim()
  if (keyword.length > 200) throw new ArchivedSessionsQueryError('keyword must contain at most 200 characters.')
  const rawSort = searchParams.get('sort') ?? 'updated-desc'
  if (!ARCHIVED_SESSIONS_SORTS.includes(rawSort as ArchivedSessionsSort)) {
    throw new ArchivedSessionsQueryError('sort is not supported.')
  }
  const pageSize = readPositiveInteger(searchParams, 'pageSize', ARCHIVED_SESSIONS_DEFAULT_PAGE_SIZE, ARCHIVED_SESSIONS_MAX_PAGE_SIZE)
  return {
    keyword,
    workspaceId: (searchParams.get('workspaceId') ?? '').trim(),
    page: readPositiveInteger(searchParams, 'page', 1, Number.MAX_SAFE_INTEGER),
    pageSize,
    sort: rawSort as ArchivedSessionsSort,
  }
}

export function normalizeArchivedSessionIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > ARCHIVED_SESSIONS_MAX_SELECTION) return null
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== 'string') return null
    const sessionId = entry.trim()
    if (sessionId === '' || sessionId.length > 200) return null
    if (seen.has(sessionId)) continue
    seen.add(sessionId)
    normalized.push(sessionId)
  }
  return normalized.length === 0 ? null : normalized
}

function normalizedName(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase()
}

function filterArchivedSessions(items: readonly ArchivedSessionDto[], query: ArchivedSessionsQueryDto): ArchivedSessionDto[] {
  const needle = normalizedName(query.keyword.trim())
  return items.filter(item => {
    if (needle !== '' && !normalizedName(item.name ?? '').includes(needle)) return false
    if (query.workspaceId === ARCHIVED_SESSIONS_NO_WORKSPACE) {
      if (item.workspaceId !== null) return false
    } else if (query.workspaceId !== '' && item.workspaceId !== query.workspaceId) return false
    return true
  })
}

function compareTime(left: number | null, right: number | null, direction: 'asc' | 'desc'): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  return direction === 'asc' ? left - right : right - left
}

function sortArchivedSessions(items: readonly ArchivedSessionDto[], sort: ArchivedSessionsSort): ArchivedSessionDto[] {
  const sorted = [...items]
  if (sort === 'created-desc') sorted.sort((left, right) => compareTime(left.createdAt, right.createdAt, 'desc'))
  else if (sort === 'created-asc') sorted.sort((left, right) => compareTime(left.createdAt, right.createdAt, 'asc'))
  else if (sort === 'updated-asc') sorted.sort((left, right) => compareTime(left.updatedAt, right.updatedAt, 'asc'))
  else if (sort === 'name-asc') {
    sorted.sort((left, right) => {
      if (left.name === null && right.name === null) return 0
      if (left.name === null) return 1
      if (right.name === null) return -1
      return archiveNameCollator.compare(left.name, right.name)
    })
  } else sorted.sort((left, right) => compareTime(left.updatedAt, right.updatedAt, 'desc'))
  return sorted
}

function archiveVersion(sessionIds: readonly string[]): string {
  return hash('sha256', JSON.stringify(sessionIds))
}

export function pageArchivedSessions(
  items: readonly ArchivedSessionDto[],
  query: ArchivedSessionsQueryDto,
  workspaces: readonly ArchivedSessionsWorkspaceDto[],
  totalArchived: number = items.length,
): ArchivedSessionsPageDto {
  const filtered = sortArchivedSessions(filterArchivedSessions(items, query), query.sort)
  const pageCount = Math.max(1, Math.ceil(filtered.length / query.pageSize))
  const page = Math.min(Math.max(1, query.page), pageCount)
  const start = (page - 1) * query.pageSize
  return {
    items: filtered.slice(start, start + query.pageSize),
    total: filtered.length,
    totalArchived,
    archiveVersion: archiveVersion(items.map(item => item.sessionId)),
    page,
    pageSize: query.pageSize,
    pageCount,
    workspaces,
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function requireRegistry(services: ArchivedSessionsServices): ArchivedSessionsRegistryLike {
  if (services.workspaceRegistry === undefined) throw new Error('Workspace registry is unavailable.')
  return services.workspaceRegistry
}

/**
 * 0.3.0-rc.4 的 session-controller 丢弃了 AgentHandle 的 dispose 闭包；按 id 释放只能
 * 找到 agent-loop 注册在 owner fiber 上的唯一生命周期 effect，调用它才会走完整的
 * cancel → whenIdle → scope → data.close → detachAgent → detachSession 清理。
 */
export function findAgentLifecycleDisposer(agent: unknown, sessionId: string): (() => unknown) | undefined {
  const ownerFiber = (agent as { ctx?: { fiber?: { parent?: { fiber?: { _disposables?: Iterable<unknown> } } } } })
    .ctx?.fiber?.parent?.fiber
  if (ownerFiber?._disposables === undefined) return undefined
  for (const candidate of ownerFiber._disposables) {
    if (typeof candidate !== 'function') continue
    for (const key of Object.getOwnPropertySymbols(candidate)) {
      const meta = Reflect.get(candidate, key) as { label?: unknown } | undefined
      if (meta?.label === `agentLoop.lifecycle(${sessionId})`) return candidate as () => unknown
    }
  }
  return undefined
}

export async function releaseLiveArchivedSession(ctx: Context, sessionId: string): Promise<void> {
  const agent = ctx.get('agents')?.get(SessionId(sessionId))
  if (agent !== undefined) {
    const dispose = findAgentLifecycleDisposer(agent, sessionId)
    if (dispose === undefined) throw new Error('找不到该会话的 Agent 生命周期，无法安全关闭。')
    await dispose()
  }
  if (ctx.get('sessions')?.get(SessionId(sessionId)) !== undefined) {
    const store = (ctx.get('sessions') as unknown as { store?: Map<string, { detach?: () => void }> }).store
    const entry = store?.get(sessionId)
    if (entry?.detach === undefined) throw new Error('会话仍处于打开状态，无法安全关闭。')
    entry.detach()
  }
  if (ctx.get('sessions')?.get(SessionId(sessionId)) !== undefined || ctx.get('agents')?.get(SessionId(sessionId)) !== undefined) {
    throw new Error('会话仍处于打开状态，无法安全关闭。')
  }
}

type ArchivedSessionDetails = Pick<ArchivedSessionDto, 'name' | 'cwd' | 'createdAt' | 'updatedAt'>

interface ArchivedSessionsIndex {
  readonly detailsById: Map<string, ArchivedSessionDetails>
  readonly failedTitleIds: Set<string>
  loadingTitles?: Promise<void>
}

async function buildArchivedSessionsIndex(
  services: ArchivedSessionsServices,
  archivedIds: ReadonlySet<string>,
  refresh: boolean,
  signal: AbortSignal,
): Promise<ArchivedSessionsIndex> {
  const { sessionQuery, sessionProjections, sessions } = services
  if (!sessionQuery) throw new Error('Session query service is unavailable.')
  const index: ArchivedSessionsIndex = { detailsById: new Map(), failedTitleIds: new Set() }
  const unresolvedIds: SessionId[] = []
  const headerById = new Map<string, SessionHeader>()
  if (!refresh) {
    // 工作区从启动和关联时建立的索引读取会话头，不访问会话存储
    for (const workspace of requireRegistry(services).list()) {
      for (const header of workspace.getSessionHeaders()) {
        if (archivedIds.has(header.id)) headerById.set(header.id, header)
      }
    }
    for (const id of archivedIds) {
      if (headerById.has(id)) continue
      const live = sessions?.get(SessionId(id))
      if (live) headerById.set(id, live.header)
    }
  }
  if (headerById.size < archivedIds.size) {
    headerById.clear()
    const records = await sessionQuery.listSessions(signal)
    signal.throwIfAborted()
    for (const { header } of records) {
      if (archivedIds.has(header.id)) headerById.set(header.id, header)
    }
  }

  let yieldAt = performance.now() + 8
  for (const header of headerById.values()) {
    if (performance.now() >= yieldAt) {
      await scheduler.yield()
      signal.throwIfAborted()
      yieldAt = performance.now() + 8
    }
    let name: string | null = null
    let updatedAt: number | null = header.cwd === undefined ? null : header.createdAt
    try {
      const live = sessions?.get(header.id)
      const projection = live
        ? sessionProjections?.getProjections(live, archiveProjectionKeys)
        : sessionProjections?.getProjectionsFromCache(header, archiveProjectionKeys)
          ?? sessionProjections?.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
      if (projection && !('error' in projection)) {
        const { title, sessionListMetadata } = projection.values
        if (typeof title === 'string' && title !== '') name = title
        updatedAt = Math.max(header.createdAt, sessionListMetadata?.lastPromptAt ?? 0)
      }
    } catch {
      // 单个会话的投影不可用时，仍保留创建时间并尝试从日志补标题
    }
    if (name === null) unresolvedIds.push(header.id)
    index.detailsById.set(header.id, { name, cwd: header.cwd ?? null, createdAt: header.createdAt, updatedAt })
  }
  if (unresolvedIds.length === 0) return index

  // DSH 每批会重新列举持久化会话并读取缺失标题的日志，所有页面共用这一次补查
  index.loadingTitles = sessionQuery.readTitleSnapshots(unresolvedIds, signal).then(observations => {
    for (const observation of observations) {
      if (observation.status === 'rejected') {
        index.failedTitleIds.add(observation.sessionId)
        continue
      }
      const title = observation.value.title
      const details = index.detailsById.get(observation.sessionId)
      if (!details || !title?.title) continue
      index.detailsById.set(observation.sessionId, {
        ...details, name: title.title, updatedAt: details.updatedAt ?? title.updatedAt,
      })
    }
  }).catch(() => {
    for (const id of unresolvedIds) index.failedTitleIds.add(id)
  }).finally(() => { index.loadingTitles = undefined })
  return index
}

export class ArchivedSessionsCache {
  private sessionIds = new Set<string>()
  private loading?: Promise<ArchivedSessionsIndex>
  private controller?: AbortController
  private expiry?: NodeJS.Timeout

  async read(services: ArchivedSessionsServices, refresh: boolean, waitForTitles: boolean): Promise<ArchivedSessionsIndex | undefined> {
    const registry = requireRegistry(services)
    const ids = registry.archivedSessionIds
    if (ids.length === 0) {
      this.clear()
      return undefined
    }
    if (refresh || !this.loading || ids.some(id => !this.sessionIds.has(id))) {
      this.clear()
      this.sessionIds = new Set(ids)
      const controller = new AbortController()
      this.controller = controller
      this.loading = buildArchivedSessionsIndex(services, this.sessionIds, refresh, controller.signal)
      void this.loading.then(async index => {
        await index.loadingTitles
        if (controller.signal.aborted) return
        this.expiry = setTimeout(() => this.clear(), ARCHIVE_CACHE_TTL_MS).unref()
      }, () => {
        if (!controller.signal.aborted) this.clear()
      })
    }

    const loading = this.loading
    try {
      const index = await loading
      if (waitForTitles) await index.loadingTitles
      if (loading === this.loading && registry.archivedSessionIds.every(id => this.sessionIds.has(id))) return index
    } catch (error) {
      if (!this.loading || loading === this.loading) throw error
    }
    // 等待期间其他窗口可能刷新或新归档了会话，旧请求也要使用最新索引
    if (!this.loading) return undefined
    return this.read(services, false, waitForTitles)
  }

  invalidate(sessionId: string): void {
    this.sessionIds.delete(sessionId)
  }

  clear(): void {
    clearTimeout(this.expiry)
    this.controller?.abort()
    this.loading = undefined
    this.sessionIds.clear()
  }
}

export async function readArchivedSessionsPage(
  services: ArchivedSessionsServices,
  requested: ArchivedSessionsQueryDto,
  cache = new ArchivedSessionsCache(),
  options: { refresh?: boolean; preview?: boolean } = {},
): Promise<ArchivedSessionsPageDto> {
  const registry = requireRegistry(services)
  const waitForTitles = !options.preview || requested.keyword !== '' || requested.sort === 'name-asc'
  const index = await cache.read(services, options.refresh === true, waitForTitles)

  // 恢复、删除和项目归属变更直接以当前注册表为准，不必重新读取其余会话
  const workspaces: ArchivedSessionsWorkspaceDto[] = []
  const workspaceBySession = new Map<string, ArchivedSessionsWorkspaceLike>()
  for (const workspace of registry.list()) {
    workspaces.push({ id: String(workspace.id), title: workspace.title, path: workspace.path })
    if (!index) continue
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace)
    }
  }
  if (!index) return pageArchivedSessions([], requested, workspaces)
  const items: ArchivedSessionDto[] = registry.archivedSessionIds.map(sessionId => {
    const details = index.detailsById.get(sessionId)
    const workspace = workspaceBySession.get(sessionId)
    return {
      sessionId,
      name: details?.name ?? null,
      ...(index.failedTitleIds.has(sessionId) ? { titleReadFailed: true } : {}),
      workspaceId: workspace === undefined ? null : String(workspace.id),
      workspaceTitle: workspace?.title ?? null,
      cwd: details?.cwd ?? null,
      createdAt: details?.createdAt ?? null,
      updatedAt: details?.updatedAt ?? details?.createdAt ?? null,
      available: details !== undefined,
    }
  })
  const page = pageArchivedSessions(items, requested, workspaces)
  if (index.loadingTitles) return { ...page, loadingTitles: true }
  if (index.failedTitleIds.size && items.some(item => item.titleReadFailed)) return { ...page, incompleteTitles: true }
  return page
}

export async function mutateArchivedSessions(
  services: ArchivedSessionsServices,
  action: ArchivedSessionsMutationAction,
  sessionIds: readonly string[],
): Promise<ArchivedSessionsMutationDto> {
  const registry = requireRegistry(services)
  const results: ArchivedSessionMutationResultDto[] = []
  if (action === 'restore') {
    for (const sessionId of sessionIds) {
      try {
        await registry.unarchiveSession(sessionId)
        results.push({ sessionId, ok: true })
      } catch (error) {
        results.push({ sessionId, ok: false, error: errorMessage(error) })
      }
    }
  } else {
    const persistence = services.sessionPersistence
    if (persistence === undefined) throw new Error('Session persistence is unavailable.')
    const ownerBySession = new Map<string, ArchivedSessionsWorkspaceLike>()
    for (const workspace of registry.list()) {
      for (const id of workspace.sessionIds) {
        if (!ownerBySession.has(id)) ownerBySession.set(id, workspace)
      }
    }
    for (const sessionId of sessionIds) {
      if (!registry.archivedSessionIds.includes(sessionId)) {
        results.push({ sessionId, ok: false, error: '会话不在已归档列表中，未执行删除。' })
        continue
      }
      if (services.sessions?.get(SessionId(sessionId)) !== undefined && services.releaseSession !== undefined) {
        try {
          await services.releaseSession(sessionId)
        } catch (error) {
          results.push({ sessionId, ok: false, error: `无法关闭已加载的会话：${errorMessage(error)}` })
          continue
        }
      }
      if (services.sessions?.get(SessionId(sessionId)) !== undefined) {
        results.push({ sessionId, ok: false, error: '会话仍处于打开状态，无法删除。请重新加载 DSH 后再试。' })
        continue
      }
      if (!persistence.capabilities().delete) {
        results.push({ sessionId, ok: false, error: '当前会话存储不支持删除。' })
        continue
      }
      const owner = ownerBySession.get(sessionId)
      let reservation: ArchivedSessionDeletionReservationLike
      try {
        reservation = await persistence.reserveDeletion(sessionId)
      } catch (error) {
        results.push({ sessionId, ok: false, error: errorMessage(error) })
        continue
      }
      try {
        // 等待存储预留期间，其他窗口可能已恢复或打开该会话
        if (!registry.archivedSessionIds.includes(sessionId) || services.sessions?.get(SessionId(sessionId)) !== undefined) {
          results.push({ sessionId, ok: false, error: '会话状态已变化，未执行删除。' })
          continue
        }
        await reservation.delete()
      } catch (error) {
        results.push({ sessionId, ok: false, error: errorMessage(error) })
        continue
      } finally {
        // delete() 成功后 release() 是空操作，失败时释放预留，避免该会话继续被锁。
        await reservation.release().catch(() => undefined)
      }
      const warnings: string[] = []
      // 会话列表在客户端留有旧的 SessionSummary；先撤掉这一行，避免清理归档和归属期间它以「未分组」闪现。
      try {
        services.notifySessionRemoved?.(sessionId)
      } catch (error) {
        warnings.push(`已删除存储，但通知会话列表移除失败：${errorMessage(error)}`)
      }
      try {
        await registry.unarchiveSession(sessionId)
      } catch (error) {
        warnings.push(`已删除存储，但移出归档列表失败：${errorMessage(error)}`)
      }
      try {
        await owner?.detachSession(sessionId)
      } catch (error) {
        warnings.push(`已删除存储，但移出工作区失败：${errorMessage(error)}`)
      }
      results.push({ sessionId, ok: true, ...(warnings.length === 0 ? {} : { warning: warnings.join('；') }) })
    }
  }
  const succeeded = results.filter(result => result.ok).length
  return { action, results, succeeded, failed: results.length - succeeded }
}

function archivedSessionsServicesFromContext(ctx: Context): ArchivedSessionsServices {
  return {
    sessionQuery: ctx.get('sessionQuery'),
    sessionProjections: ctx.get('sessionProjections'),
    workspaceRegistry: ctx.get('workspaceRegistry') as unknown as ArchivedSessionsRegistryLike | undefined,
    sessionPersistence: ctx.get('sessionPersistence') as unknown as ArchivedSessionsPersistenceLike | undefined,
    sessions: ctx.get('sessions'),
    releaseSession: sessionId => releaseLiveArchivedSession(ctx, sessionId),
    notifySessionRemoved: sessionId => {
      (ctx as unknown as { emit(event: 'api-session/removed', sessionId: string): void })
        .emit('api-session/removed', sessionId)
    },
  }
}

/** Web route for the plugin page's archived-session manager. */
export function registerArchivedSessionsRoutes(ctx: Context): () => void {
  const cache = new ArchivedSessionsCache()
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== ARCHIVED_SESSIONS_PATH) {
      sendJson(response, 404, { ok: false, error: 'Not Found' })
      return
    }
    if (request.method === 'GET') {
      try {
        const query = parseArchivedSessionsQuery(url.searchParams)
        const value = await readArchivedSessionsPage(archivedSessionsServicesFromContext(ctx), query, cache, {
          refresh: url.searchParams.get('refresh') === '1',
          preview: url.searchParams.get('preview') === '1',
        })
        sendJson(response, 200, { ok: true, value })
      } catch (error) {
        sendJson(response, error instanceof ArchivedSessionsQueryError ? 400 : 500, { ok: false, error: errorMessage(error) })
      }
      return
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'Method Not Allowed' })
      return
    }
    if (!isSameOriginMutation(request)) {
      sendJson(response, 403, { ok: false, error: 'Cross-origin request rejected.' })
      return
    }
    let body: Record<string, unknown>
    try {
      body = await readRequestJsonObject(request)
    } catch {
      sendJson(response, 400, { ok: false, error: 'Malformed JSON request.' })
      return
    }
    const action = body.action
    if (action !== 'restore' && action !== 'delete' && action !== 'deleteAll') {
      sendJson(response, 400, { ok: false, error: 'Unsupported archive action.' })
      return
    }
    try {
      const services = archivedSessionsServicesFromContext(ctx)
      let sessionIds: readonly string[] | null
      if (action === 'deleteAll') {
        // 只删除用户确认过的完整名单，不能用总数判断是否新增或替换了会话
        sessionIds = [...requireRegistry(services).archivedSessionIds]
        if (sessionIds.length === 0 || body.totalArchived !== sessionIds.length || body.archiveVersion !== archiveVersion(sessionIds)) {
          sendJson(response, 409, { ok: false, error: 'Archived sessions changed. Review the list and confirm again.' })
          return
        }
      } else {
        sessionIds = normalizeArchivedSessionIds(body.sessionIds)
        if (sessionIds === null) {
          sendJson(response, 400, { ok: false, error: 'sessionIds must be a non-empty array of valid session ids.' })
          return
        }
      }
      const value = await mutateArchivedSessions(services, action, sessionIds)
      for (const result of value.results) {
        if (result.ok) cache.invalidate(result.sessionId)
      }
      sendJson(response, 200, { ok: true, value })
    } catch (error) {
      sendJson(response, 500, { ok: false, error: errorMessage(error) })
    }
  }
  const unregister = ctx.webServer.register({ kind: 'exact', path: ARCHIVED_SESSIONS_PATH, handler })
  const offArchive = ctx.on('workspace/session-archived', ({ sessionId }) => cache.invalidate(sessionId))
  return () => {
    offArchive()
    unregister()
    cache.clear()
  }
}
