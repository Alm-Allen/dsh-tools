import { Readable } from 'node:stream'
import { Context, symbols } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SESSION_FORMAT_VERSION, SessionId, SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import type { SessionRecord, SessionTitleObservationResult } from '@deepseek-ai/dsh-session-query'
import {
  ArchivedSessionsCache,
  ArchivedSessionsQueryError,
  findAgentLifecycleDisposer,
  mutateArchivedSessions,
  normalizeArchivedSessionIds,
  pageArchivedSessions,
  parseArchivedSessionsQuery,
  readArchivedSessionsPage,
  registerArchivedSessionsRoutes,
  type ArchivedSessionsRegistryLike,
  type ArchivedSessionsServices,
  type ArchivedSessionsWorkspaceLike,
} from '../src/host/archived-sessions.ts'
import {
  ARCHIVED_SESSIONS_PATH,
  EMPTY_ARCHIVED_SESSIONS_QUERY,
  type ArchivedSessionDto,
} from '../src/shared/archived-sessions.ts'

function item(overrides: Partial<ArchivedSessionDto> & Pick<ArchivedSessionDto, 'sessionId' | 'name'>): ArchivedSessionDto {
  return {
    workspaceId: null, workspaceTitle: null, cwd: null, createdAt: null, updatedAt: null, available: true, ...overrides,
  }
}

function sessionRecord(id: string, createdAt: number, cwd?: string): SessionRecord {
  return {
    header: { id: SessionId(id), createdAt, cwd, version: SESSION_FORMAT_VERSION, isSeeded: false },
    live: false, persisted: true,
  }
}

describe('archived sessions query', () => {
  it('parses URL query parameters and rejects invalid paging and sorting', () => {
    const query = parseArchivedSessionsQuery(new URLSearchParams({
      keyword: '  项目  ', workspaceId: 'w1', page: '2', pageSize: '50', sort: 'name-asc',
    }))
    expect(query).toEqual({
      keyword: '项目', workspaceId: 'w1', page: 2, pageSize: 50, sort: 'name-asc',
    })
    expect(parseArchivedSessionsQuery(new URLSearchParams())).toEqual(EMPTY_ARCHIVED_SESSIONS_QUERY)
    expect(() => parseArchivedSessionsQuery(new URLSearchParams('page=0'))).toThrow(ArchivedSessionsQueryError)
    expect(() => parseArchivedSessionsQuery(new URLSearchParams('pageSize=101'))).toThrow(ArchivedSessionsQueryError)
    expect(() => parseArchivedSessionsQuery(new URLSearchParams('sort=unknown'))).toThrow(ArchivedSessionsQueryError)
  })

  it('filters session names fuzzily and by project, then sorts and pages', () => {
    const items = [
      item({ sessionId: 'a', name: 'Alpha One', workspaceId: 'w1', workspaceTitle: 'One', createdAt: 300, updatedAt: 100 }),
      item({ sessionId: 'b', name: 'Beta Report', workspaceId: 'w2', workspaceTitle: 'Two', createdAt: 100, updatedAt: 300 }),
      item({ sessionId: 'c', name: 'alpha Two', workspaceId: 'w1', workspaceTitle: 'One', createdAt: 200, updatedAt: 200 }),
      item({ sessionId: 'd', name: null, workspaceId: null, workspaceTitle: null, createdAt: 50, updatedAt: 50 }),
    ]
    const byName = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, keyword: ' ALPHA ', sort: 'name-asc' }, [], 4)
    expect(byName.items.map(row => row.sessionId)).toEqual(['a', 'c'])
    expect(byName.total).toBe(2)
    expect(byName.totalArchived).toBe(4)

    const byCondition = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, workspaceId: 'w1' }, [], 4)
    expect(byCondition.items.map(row => row.sessionId)).toEqual(['c', 'a'])

    const unassigned = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, workspaceId: '__none__' }, [], 4)
    expect(unassigned.items.map(row => row.sessionId)).toEqual(['d'])

    const firstPage = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, pageSize: 2 }, [], 4)
    expect(firstPage.items.map(row => row.sessionId)).toEqual(['b', 'c'])
    expect(firstPage).toMatchObject({ total: 4, page: 1, pageSize: 2, pageCount: 2 })
    const secondPage = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, page: 2, pageSize: 2 }, [], 4)
    expect(secondPage.items.map(row => row.sessionId)).toEqual(['a', 'd'])
    const farPage = pageArchivedSessions(items, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, page: 99, pageSize: 2 }, [], 4)
    expect(farPage.page).toBe(2)
  })

  it('builds rows from archived ids, enriches titles and activity time, and keeps missing records visible', async () => {
    const registry = {
      archivedSessionIds: ['a', 'b', 'ghost'],
      list: () => [
        { id: 'w1', title: 'Workspace One', defaultEnvironmentId: 'e1', sessionIds: ['a'], getSessionHeaders: () => [], detachSession: async () => undefined },
      ],
      environments: { mainDirectory: (id: string) => id === 'e1' ? 'C:/one' : '' },
      unarchiveSession: async () => undefined,
      deleteSession: async () => [],
    } satisfies ArchivedSessionsRegistryLike
    const services: ArchivedSessionsServices = {
      workspaceRegistry: registry,
      sessionProjections: {
        getProjections: vi.fn(),
        getProjectionsFromCache: header => header.id === 'a'
          ? { values: { title: 'Alpha Plan', sessionListMetadata: { blank: false, lastPromptAt: 500 } }, asOfSeq: -1, meta: {} }
          : undefined,
      },
      sessionQuery: {
        listSessions: async () => [sessionRecord('a', 100, 'C:/a'), sessionRecord('b', 200)],
        readTitleSnapshots: async ids => ids.map(sessionId => ({
          sessionId, status: 'fulfilled',
          value: {
            session: sessionRecord(sessionId, 200).header,
            title: { title: 'Beta Plan', updatedAt: 400, source: { kind: 'user' }, messageSeqs: [], eventSeq: SessionSeq(0) },
          },
        })),
      },
    }
    const page = await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY)
    expect(page.totalArchived).toBe(3)
    expect(page.workspaces).toEqual([{ id: 'w1', title: 'Workspace One', path: 'C:/one' }])
    expect(page.items[0]).toMatchObject({ sessionId: 'a', name: 'Alpha Plan', workspaceId: 'w1', workspaceTitle: 'Workspace One', cwd: 'C:/a', createdAt: 100, updatedAt: 500, available: true })
    expect(page.items[1]).toMatchObject({ sessionId: 'b', name: 'Beta Plan', workspaceId: null, createdAt: 200, updatedAt: 400, available: true })
    expect(page.items[2]).toMatchObject({ sessionId: 'ghost', name: null, createdAt: null, updatedAt: null, available: false })
  })
})

describe('归档会话索引', () => {
  it('工作区索引覆盖所有归档时跳过全量列表和日志，手动刷新仍能识别已丢失的记录', async () => {
    const cache = new ArchivedSessionsCache()
    const header = sessionRecord('a', 100, '/work').header
    const workspace = {
      id: 'w', title: 'Workspace', defaultEnvironmentId: 'e1', sessionIds: ['a'],
      getSessionHeaders: vi.fn(() => [header]), detachSession: vi.fn(),
    }
    const listSessions = vi.fn(async () => [])
    const readTitleSnapshots = vi.fn()
    const services: ArchivedSessionsServices = {
      workspaceRegistry: { archivedSessionIds: ['a'], environments: { mainDirectory: () => '/work' }, list: () => [workspace], unarchiveSession: vi.fn(), deleteSession: async () => [] },
      sessionQuery: { listSessions, readTitleSnapshots },
      sessionProjections: {
        getProjections: vi.fn(),
        getProjectionsFromCache: () => ({ values: { title: 'Cached' }, asOfSeq: -1, meta: {} }),
      },
    }
    await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache)
    const result = await readArchivedSessionsPage(services, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, keyword: 'CACHED' }, cache)
    expect(result.items).toMatchObject([{ name: 'Cached', workspaceId: 'w', available: true }])
    expect(workspace.getSessionHeaders).toHaveBeenCalledTimes(1)
    expect(listSessions).not.toHaveBeenCalled()
    expect(readTitleSnapshots).not.toHaveBeenCalled()
    const refreshed = await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache, { refresh: true })
    expect(refreshed.items[0]?.available).toBe(false)
    expect(listSessions).toHaveBeenCalledTimes(1)
    cache.clear()
  })

  it('仅为归档会话取投影，预览、搜索和按名称排序共用一批标题', async () => {
    const cache = new ArchivedSessionsCache()
    const archivedSessionIds = ['a', 'b', 'ghost']
    const live = { id: SessionId('a'), header: sessionRecord('a', 10).header } as Session
    const listSessions = vi.fn(async () => [sessionRecord('a', 10), sessionRecord('b', 20, 'project'), sessionRecord('other', 30)])
    const getProjections = vi.fn(() => ({ asOfSeq: -1 as const, meta: {}, values: { title: 'Beta', sessionListMetadata: { blank: false, lastPromptAt: 40 } } }))
    const getProjectionsFromCache = vi.fn(() => ({ asOfSeq: -1 as const, meta: {}, values: { sessionListMetadata: { blank: false, lastPromptAt: 25 } } }))
    const titles = Promise.withResolvers<SessionTitleObservationResult[]>()
    const readTitleSnapshots = vi.fn(() => titles.promise)
    const services: ArchivedSessionsServices = {
      workspaceRegistry: { archivedSessionIds, list: () => [], unarchiveSession: vi.fn(), deleteSession: async () => [], environments: { mainDirectory: () => '' } },
      sessions: { get: id => id === live.id ? live : undefined },
      sessionQuery: { listSessions, readTitleSnapshots },
      sessionProjections: { getProjections, getProjectionsFromCache },
    }
    const preview = await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache, { preview: true })
    expect(preview.loadingTitles).toBe(true)
    expect(preview.items.map(row => row.name)).toEqual(['Beta', null, null])
    expect(getProjections).toHaveBeenCalledWith(live, ['title', 'sessionListMetadata'])
    expect(getProjectionsFromCache).toHaveBeenCalledTimes(1)
    expect(getProjectionsFromCache).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }), ['title', 'sessionListMetadata'])
    expect(readTitleSnapshots).toHaveBeenCalledWith(['b'], expect.any(AbortSignal))

    const byName = readArchivedSessionsPage(services, {
      ...EMPTY_ARCHIVED_SESSIONS_QUERY, sort: 'name-asc', pageSize: 1,
    }, cache, { preview: true })
    const byKeyword = readArchivedSessionsPage(services, {
      ...EMPTY_ARCHIVED_SESSIONS_QUERY, keyword: 'ALPHA',
    }, cache, { preview: true })
    titles.resolve([{
      sessionId: SessionId('b'), status: 'fulfilled',
      value: {
        session: sessionRecord('b', 20, 'project').header,
        title: { title: 'Alpha', updatedAt: 30, source: { kind: 'user' }, messageSeqs: [], eventSeq: SessionSeq(0) },
      },
    }])
    expect((await byName).items[0]?.sessionId).toBe('b')
    expect(await byKeyword).toMatchObject({ total: 1, items: [{ name: 'Alpha', updatedAt: 25 }] })
    const next = await readArchivedSessionsPage(services, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, pageSize: 1, page: 2 }, cache)
    expect(next.items[0]?.sessionId).toBe('b')
    expect(next.loadingTitles).toBeUndefined()
    expect(listSessions).toHaveBeenCalledTimes(1)
    expect(readTitleSnapshots).toHaveBeenCalledTimes(1)
    cache.clear()
  })

  it('归档减少和工作区更名无需重读，会话重新归档和手动刷新时更新索引', async () => {
    const cache = new ArchivedSessionsCache()
    const archivedSessionIds = ['a', 'b']
    const workspace = { id: 'w', defaultEnvironmentId: 'e1', title: 'One', sessionIds: ['a'], getSessionHeaders: () => [], detachSession: vi.fn() }
    const listSessions = vi.fn(async () => archivedSessionIds.map(id => sessionRecord(id, 1)))
    let title = 'Original'
    const services: ArchivedSessionsServices = {
      workspaceRegistry: { archivedSessionIds, environments: { mainDirectory: () => '/work' }, list: () => [workspace], unarchiveSession: vi.fn(), deleteSession: async () => [] },
      sessionQuery: { listSessions, readTitleSnapshots: vi.fn() },
      sessionProjections: { getProjections: vi.fn(), getProjectionsFromCache: () => ({ values: { title }, asOfSeq: -1, meta: {} }) },
    }
    const load = (refresh = false) => readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache, { refresh })
    await Promise.all([load(), load()])
    archivedSessionIds.pop()
    cache.invalidate('b')
    workspace.title = 'Renamed'
    expect(await load()).toMatchObject({ total: 1, items: [{ sessionId: 'a', workspaceTitle: 'Renamed' }] })
    expect(listSessions).toHaveBeenCalledTimes(1)
    archivedSessionIds.push('b')
    title = 'Rearchived'
    expect((await load()).items[1]?.name).toBe('Rearchived')
    title = 'Refreshed'
    expect((await load(true)).items[0]?.name).toBe('Refreshed')
    expect(listSessions).toHaveBeenCalledTimes(3)
    archivedSessionIds.length = 0
    expect(await load()).toMatchObject({ total: 0, items: [] })
    expect(listSessions).toHaveBeenCalledTimes(3)
    expect(services.sessionQuery?.readTitleSnapshots).not.toHaveBeenCalled()
  })

  it('刷新会中止旧补查，之前发出的搜索也读到刷新后的结果', async () => {
    const cache = new ArchivedSessionsCache()
    const pendingTitles = Promise.withResolvers<SessionTitleObservationResult[]>()
    const listSessions = vi.fn(async () => [sessionRecord('a', 10)])
    const readTitleSnapshots = vi.fn((_ids: readonly SessionId[], _signal?: AbortSignal) => pendingTitles.promise)
    const services: ArchivedSessionsServices = {
      workspaceRegistry: { archivedSessionIds: ['a'], list: () => [], unarchiveSession: vi.fn(), deleteSession: async () => [], environments: { mainDirectory: () => '' } },
      sessionQuery: { listSessions, readTitleSnapshots },
      sessionProjections: {
        getProjections: vi.fn(),
        getProjectionsFromCache: () => listSessions.mock.calls.length > 1
          ? { values: { title: 'Updated' }, asOfSeq: -1, meta: {} }
          : undefined,
      },
    }
    const preview = await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache, { preview: true })
    expect(preview.loadingTitles).toBe(true)
    const search = readArchivedSessionsPage(services, { ...EMPTY_ARCHIVED_SESSIONS_QUERY, keyword: 'updated' }, cache)
    const fresh = await readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache, { refresh: true })
    expect(readTitleSnapshots.mock.calls[0][1]?.aborted).toBe(true)
    pendingTitles.reject(new Error('aborted'))
    expect(fresh.items[0]?.name).toBe('Updated')
    expect(await search).toEqual(fresh)
    expect(listSessions).toHaveBeenCalledTimes(2)
    cache.clear()
  })

  it('读取列表失败后可重试，补查失败仍保留归档行，到期后重新读取', async () => {
    vi.useFakeTimers()
    const cache = new ArchivedSessionsCache()
    try {
      const listSessions = vi.fn(async () => [sessionRecord('a', 10)]).mockRejectedValueOnce(new Error('unavailable'))
      const services: ArchivedSessionsServices = {
        workspaceRegistry: { archivedSessionIds: ['a'], list: () => [], unarchiveSession: vi.fn(), deleteSession: async () => [], environments: { mainDirectory: () => '' } },
        sessionQuery: { listSessions, readTitleSnapshots: vi.fn().mockRejectedValue(new Error('failed')) },
      }
      const load = () => readArchivedSessionsPage(services, EMPTY_ARCHIVED_SESSIONS_QUERY, cache)
      await expect(load()).rejects.toThrow('unavailable')
      expect(await load()).toMatchObject({ incompleteTitles: true, items: [{ available: true, name: null, updatedAt: 10, titleReadFailed: true }] })
      await load()
      expect(listSessions).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await load()
      expect(listSessions).toHaveBeenCalledTimes(3)
    } finally {
      cache.clear()
      vi.useRealTimers()
    }
  })
})

describe('全部删除归档会话', () => {
  function setup(archivedSessionIds: string[]) {
    const deleteSession = vi.fn(async (id: string) => {
      const index = archivedSessionIds.indexOf(id)
      if (index >= 0) archivedSessionIds.splice(index, 1)
      return [id]
    })
    const registry = {
      archivedSessionIds, list: () => [], environments: { mainDirectory: () => '' }, deleteSession,
      unarchiveSession: async (id: string) => {
        const index = archivedSessionIds.indexOf(id)
        if (index >= 0) archivedSessionIds.splice(index, 1)
      },
    }
    const services = {
      workspaceRegistry: registry,
      sessionQuery: { listSessions: async () => archivedSessionIds.map(id => sessionRecord(id, 1)) },
      sessionProjections: { getProjectionsFromCache: (header: { id: string }) => ({ values: { title: header.id } }) },
    }
    let handler: WebRoute['handler']
    const dispose = registerArchivedSessionsRoutes({
      webServer: { register(route: WebRoute) { handler = route.handler; return vi.fn() } },
      get: (key: keyof typeof services) => services[key],
      emit: vi.fn(), on: () => vi.fn(),
    } as never)
    onTestFinished(dispose)
    const call = async (body?: unknown, origin = 'http://localhost') => {
      const request = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), {
        headers: { host: 'localhost', origin }, method: body ? 'POST' : 'GET',
        url: `${ARCHIVED_SESSIONS_PATH}?keyword=visible&pageSize=1`,
      })
      const response = { writeHead: vi.fn(), end: vi.fn() }
      await handler(request as never, response as never, {} as never)
      return { status: response.writeHead.mock.calls[0][0], value: JSON.parse(response.end.mock.calls[0][0]).value }
    }
    return { call, deleteSession }
  }

  it('筛选结果只有一行也按完整归档名单删除，支持超过 500 条且保留普通批量上限', async () => {
    const ids = ['visible', ...Array.from({ length: 500 }, (_, i) => `hidden-${i}`)]
    const { call, deleteSession } = setup(ids)
    const { value } = await call()
    expect(value).toMatchObject({ total: 1, totalArchived: 501 })
    expect((await call({ action: 'delete', sessionIds: ids })).status).toBe(400)
    const result = await call({ action: 'deleteAll', totalArchived: value.totalArchived, archiveVersion: value.archiveVersion })
    expect(result).toMatchObject({ status: 200, value: { action: 'deleteAll', succeeded: 501, failed: 0 } })
    expect(deleteSession).toHaveBeenCalledTimes(501)
    expect((await call()).value.totalArchived).toBe(0)
  })

  it('缺少确认、跨站请求或名单等量替换时均不删除', async () => {
    const ids = ['visible', 'original']
    const { call, deleteSession } = setup(ids)
    const { value } = await call()
    const confirmation = { action: 'deleteAll', totalArchived: 2, archiveVersion: value.archiveVersion }
    expect((await call({ action: 'deleteAll' })).status).toBe(409)
    expect((await call(confirmation, 'https://example.com')).status).toBe(403)
    ids[1] = 'new'
    expect((await call(confirmation)).status).toBe(409)
    expect(deleteSession).not.toHaveBeenCalled()
  })

  it('删除过程中跳过刚恢复的会话，不追加新归档，仍处理其余项目', async () => {
    const ids = ['visible', 'restored', 'locked', 'last']
    const { call, deleteSession } = setup(ids)
    const { value } = await call()
    deleteSession.mockImplementationOnce(async () => {
      ids.splice(0, 2, 'new')
      return ['visible']
    }).mockRejectedValueOnce(new Error('locked'))
    const result = await call({ action: 'deleteAll', totalArchived: value.totalArchived, archiveVersion: value.archiveVersion })
    expect(result.value).toMatchObject({ succeeded: 2, failed: 2 })
    expect(deleteSession.mock.calls).toEqual([['visible'], ['locked'], ['last']])
    expect(ids).toEqual(['new', 'locked'])
    expect(result.value.results).toContainEqual({ sessionId: 'restored', ok: false, error: '会话不在已归档列表中，未执行删除。' })
  })
})

describe('archived sessions mutation', () => {
  it('normalizes selection ids and rejects malformed batches', () => {
    expect(normalizeArchivedSessionIds(['a', ' a ', 'b'])).toEqual(['a', 'b'])
    expect(normalizeArchivedSessionIds([])).toBeNull()
    expect(normalizeArchivedSessionIds('a')).toBeNull()
    expect(normalizeArchivedSessionIds([''])).toBeNull()
    expect(normalizeArchivedSessionIds([1])).toBeNull()
  })

  it('restores every requested session and reports individual failures', async () => {
    const unarchiveSession = vi.fn(async (id: string) => { if (id === 'b') throw new Error('locked') })
    const registry = { archivedSessionIds: ['a', 'b'], list: () => [], unarchiveSession } satisfies ArchivedSessionsRegistryLike
    const result = await mutateArchivedSessions({ workspaceRegistry: registry }, 'restore', ['a', 'b'])
    expect(result).toEqual({
      action: 'restore', succeeded: 1, failed: 1,
      results: [{ sessionId: 'a', ok: true }, { sessionId: 'b', ok: false, error: 'locked' }],
    })
    expect(unarchiveSession.mock.calls).toEqual([['a'], ['b']])
  })

  it('deletes archived sessions through WorkspaceRegistry.deleteSession, notifies removed ids, and skips unsafe ids', async () => {
    const archivedSessionIds = ['a', 'b', 'd']
    const workspace = {
      id: 'w1', title: 'One', defaultEnvironmentId: 'e1', sessionIds: ['a'], getSessionHeaders: () => [], detachSession: vi.fn(async () => undefined),
    } satisfies ArchivedSessionsWorkspaceLike
    const deleteSession = vi.fn(async (id: string) => {
      if (id === 'b') throw new Error('busy')
      const index = archivedSessionIds.indexOf(id)
      if (index >= 0) archivedSessionIds.splice(index, 1)
      return id === 'a' ? ['a', 'a-child'] : [id]
    })
    const registry = {
      archivedSessionIds,
      environments: { mainDirectory: () => 'C:/one' },
      list: () => [workspace],
      unarchiveSession: vi.fn(async (id: string) => { const index = archivedSessionIds.indexOf(id); if (index >= 0) archivedSessionIds.splice(index, 1) }),
      deleteSession,
    } satisfies ArchivedSessionsRegistryLike
    const sessions = { get: (id: string) => id === 'd' ? { id: SessionId(id) } as Session : undefined }
    const notifySessionRemoved = vi.fn()
    const result = await mutateArchivedSessions({ workspaceRegistry: registry, sessions, notifySessionRemoved }, 'delete', ['a', 'b', 'c', 'd'])
    expect(result.succeeded).toBe(1)
    expect(result.results).toEqual([
      { sessionId: 'a', ok: true },
      { sessionId: 'b', ok: false, error: 'busy' },
      { sessionId: 'c', ok: false, error: '会话不在已归档列表中，未执行删除。' },
      { sessionId: 'd', ok: false, error: '会话仍处于打开状态，无法删除。请重新加载 DSH 后再试。' },
    ])
    expect(deleteSession.mock.calls).toEqual([['a'], ['b']])
    expect(notifySessionRemoved.mock.calls).toEqual([['a'], ['a-child']])
    expect(deleteSession.mock.invocationCallOrder[0]).toBeLessThan(notifySessionRemoved.mock.invocationCallOrder[0])
    expect(registry.unarchiveSession).not.toHaveBeenCalled()
    expect(workspace.detachSession).not.toHaveBeenCalled()
  })

  it('releases a loaded archived session through its agent lifecycle before deleting', async () => {
    const archivedSessionIds = ['d']
    let live = true
    const deleteSession = vi.fn(async () => { live = false; return ['d'] })
    const registry = {
      archivedSessionIds, environments: { mainDirectory: () => '' }, list: () => [], unarchiveSession: vi.fn(async () => undefined), deleteSession,
    } satisfies ArchivedSessionsRegistryLike
    const releaseSession = vi.fn(async () => { live = false })
    const result = await mutateArchivedSessions({
      workspaceRegistry: registry,
      sessions: { get: () => live ? { id: SessionId('d') } as Session : undefined },
      releaseSession,
    }, 'delete', ['d'])
    expect(result).toMatchObject({ succeeded: 1, failed: 0 })
    expect(releaseSession).toHaveBeenCalledWith('d')
    expect(deleteSession).toHaveBeenCalledWith('d')
    expect(releaseSession.mock.invocationCallOrder[0]).toBeLessThan(deleteSession.mock.invocationCallOrder[0])
  })

  it('finds the exact agent-loop lifecycle effect among owner fiber disposables', () => {
    const lifecycle = Object.assign(() => undefined, { [symbols.effect]: { label: 'agentLoop.lifecycle(s1)' } })
    const unrelated = Object.assign(() => undefined, { [symbols.effect]: { label: 'agentLoop.lifecycle(s2)' } })
    const agent = { ctx: { fiber: { parent: { fiber: { _disposables: [unrelated, lifecycle] } } } } }
    expect(findAgentLifecycleDisposer(agent, 's1')).toBe(lifecycle)
    expect(findAgentLifecycleDisposer(agent, 'missing')).toBeUndefined()
  })

  it('finds the lifecycle effect on the session-controller fiber', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const owner = await ctx.plugin(() => {})
    const loop = await ctx.plugin(() => {})
    const lifecycle = owner.ctx.effect(() => () => {}, 'agentLoop.lifecycle(s1)')
    const agent = { ctx: { fiber: { parent: loop.ctx } } }
    expect(findAgentLifecycleDisposer(agent, 's1', ctx.registry)).toBe(lifecycle)
  })
})
