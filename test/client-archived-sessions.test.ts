import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArchivedSessionsChangedError, loadArchivedSessions, requestArchivedSessionsMutation } from '../src/client/archived-sessions/api.ts'
import { EMPTY_ARCHIVED_SESSIONS_QUERY, type ArchivedSessionsPageDto } from '../src/shared/archived-sessions.ts'
import {
  ARCHIVED_SESSIONS_SEARCH_DEBOUNCE_MS,
  buildArchivedSessionsUrl,
  groupArchivedSessionsByWorkspace,
  removeArchivedSessionsFromPage,
  scheduleArchivedSessionsSearch,
} from '../src/client/archived-sessions/query.ts'

describe('archived sessions client query', () => {
  it('encodes only active conditions and always includes paging and sort', () => {
    const url = new URL(buildArchivedSessionsUrl({
      ...EMPTY_ARCHIVED_SESSIONS_QUERY,
      keyword: '季度 报告', workspaceId: 'w1', page: 3, pageSize: 50, sort: 'name-asc',
    }), 'http://dsh.local')
    expect(url.pathname).toBe('/api/dsh-tools/archived-sessions')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      keyword: '季度 报告', workspaceId: 'w1', page: '3', pageSize: '50', sort: 'name-asc',
    })
    expect(buildArchivedSessionsUrl(EMPTY_ARCHIVED_SESSIONS_QUERY)).toBe('/api/dsh-tools/archived-sessions?page=1&pageSize=20&sort=updated-desc')
  })

})

describe('归档管理页分组', () => {
  it('按工作区聚合当前页，并保留原顺序', () => {
    const row = (sessionId: string, workspaceId: string | null, workspaceTitle: string | null) => ({ sessionId, name: sessionId, workspaceId, workspaceTitle, cwd: null, createdAt: null, updatedAt: null, available: true })
    const groups = groupArchivedSessionsByWorkspace([row('a', 'w1', 'One'), row('b', null, null), row('c', 'w1', 'One')])
    expect(groups.map(group => [group.key, group.title, group.items.map(item => item.sessionId)])).toEqual([
      ['w1', 'One', ['a', 'c']], ['__none__', null, ['b']],
    ])
  })
})

describe('归档会话预览', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('刷新时先展示预览，再等待同一份索引，不重复发起刷新', async () => {
    const preview = { loadingTitles: true, items: [{ name: null }] }
    const complete = { items: [{ name: 'Project' }] }
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, value: preview }))
      .mockResolvedValueOnce(Response.json({ ok: true, value: complete }))
    vi.stubGlobal('fetch', request)
    const onPreview = vi.fn()
    const { signal } = new AbortController()
    const page = await loadArchivedSessions(EMPTY_ARCHIVED_SESSIONS_QUERY, signal, { refresh: true, onPreview })
    expect(onPreview).toHaveBeenCalledWith(preview)
    expect(onPreview.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[1])
    expect(page).toEqual(complete)
    expect(request).toHaveBeenCalledTimes(2)
    const first = new URL(request.mock.calls[0][0], 'http://dsh.local')
    expect(first.searchParams.get('preview')).toBe('1')
    expect(first.searchParams.get('refresh')).toBe('1')
    expect(request.mock.calls[1][0]).toBe(buildArchivedSessionsUrl(EMPTY_ARCHIVED_SESSIONS_QUERY))
    expect(request.mock.calls[1][1].signal).toBe(signal)
  })

  it('标题齐全时仅发起一次请求', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ ok: true, value: { total: 0 } }))
    vi.stubGlobal('fetch', request)
    const onPreview = vi.fn()
    await loadArchivedSessions(EMPTY_ARCHIVED_SESSIONS_QUERY, undefined, { onPreview })
    expect(request).toHaveBeenCalledTimes(1)
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('切换查询后忽略迟到的预览，不再请求旧结果', async () => {
    const controller = new AbortController()
    const request = vi.fn().mockResolvedValue(Response.json({ ok: true, value: { loadingTitles: true } }))
    vi.stubGlobal('fetch', request)
    const onPreview = vi.fn()
    const page = loadArchivedSessions(EMPTY_ARCHIVED_SESSIONS_QUERY, controller.signal, { onPreview })
    controller.abort()
    await expect(page).rejects.toMatchObject({ name: 'AbortError' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(onPreview).not.toHaveBeenCalled()
  })
})

describe('全部删除确认', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('按已确认的总数和版本发起一次请求，名单变化时不自动重试', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ ok: false }, { status: 409 }))
    vi.stubGlobal('fetch', request)
    const target = { action: 'deleteAll' as const, totalArchived: 600, archiveVersion: 'confirmed' }
    await expect(requestArchivedSessionsMutation(target)).rejects.toBeInstanceOf(ArchivedSessionsChangedError)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'same-origin', body: JSON.stringify(target) })
  })
})

describe('archived sessions page snapshot', () => {
  it('removes a successfully deleted row immediately and adjusts paging totals', () => {
    const item = (sessionId: string) => ({
      sessionId, name: sessionId, workspaceId: null, workspaceTitle: null, cwd: null,
      createdAt: null, updatedAt: null, available: true,
    })
    const page: ArchivedSessionsPageDto = {
      items: [item('a'), item('b')], total: 2, totalArchived: 5, archiveVersion: 'v1', page: 1, pageSize: 20, pageCount: 1, workspaces: [],
    }
    const next = removeArchivedSessionsFromPage(page, new Set(['a']))
    expect(next.items.map(row => row.sessionId)).toEqual(['b'])
    expect(next.total).toBe(1)
    expect(next.totalArchived).toBe(4)
    expect(removeArchivedSessionsFromPage(page, new Set(['missing']))).toBe(page)
  })
})

describe('archived sessions search debounce', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('runs a search only after the whole debounce interval and lets a newer input cancel it', () => {
    const onSearch = vi.fn()
    const cancel = scheduleArchivedSessionsSearch('first', onSearch)
    vi.advanceTimersByTime(ARCHIVED_SESSIONS_SEARCH_DEBOUNCE_MS - 1)
    expect(onSearch).not.toHaveBeenCalled()
    cancel()
    vi.advanceTimersByTime(1)
    expect(onSearch).not.toHaveBeenCalled()

    scheduleArchivedSessionsSearch('second', onSearch)
    vi.advanceTimersByTime(ARCHIVED_SESSIONS_SEARCH_DEBOUNCE_MS)
    expect(onSearch).toHaveBeenCalledTimes(1)
  })
})
