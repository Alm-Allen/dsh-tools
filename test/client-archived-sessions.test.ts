import { describe, expect, it, vi } from 'vitest'
import type { SessionSearchItem, SessionSearchStreamRequest } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import { filterArchivedGroups, searchArchivePage } from '../src/client/archived-sessions/search.ts'
import {
  deleteArchivedSessions, groupArchivedSessions, restoreArchivedSessions, sameArchivedSessionList,
} from '../src/client/archived-sessions/model.ts'

describe('archived session grouping', () => {
  it('groups archived sessions by workspace catalog order and keeps unassigned sessions last', () => {
    const workspaces = [
      { workspaceId: 'w1', title: 'Work', sessionIds: ['a', 'b'] },
      { workspaceId: 'w2', title: 'Other', sessionIds: ['c'] },
    ]
    const sessionsById = {
      a: { id: 'a', displayTitle: 'Alpha', updatedAt: 10 },
      b: { id: 'b', displayTitle: 'Beta', updatedAt: 20 },
      c: { id: 'c', title: 'Gamma', updatedAt: 30 },
      d: { id: 'd', displayTitle: 'Delta', updatedAt: 40 },
    }
    const groups = groupArchivedSessions(['b', 'c', 'a', 'd'], workspaces, sessionsById)
    expect(groups.map(group => [group.key, group.title, group.rows.map(row => row.sessionId)])).toEqual([
      ['w1', 'Work', ['b', 'a']], ['w2', 'Other', ['c']], ['__none__', null, ['d']],
    ])
    expect(groups[0]?.rows.map(row => [row.name, row.updatedAt])).toEqual([['Beta', 20], ['Alpha', 10]])
    expect(groups[1]?.rows[0]?.name).toBe('Gamma')
  })

  it('uses the session id as the name when no display summary exists', () => {
    const groups = groupArchivedSessions(['missing'], [], {})
    expect(groups).toEqual([{ key: '__none__', title: null, rows: [{ sessionId: 'missing', name: 'missing', workspaceId: null, workspaceTitle: null, updatedAt: null }] }])
  })
})

describe('archived session search', () => {
  const hit = (id: string, field: SessionSearchItem['field']): SessionSearchItem => ({
    sessionId: id as SessionId, field, snippet: 'Matched content', highlights: [{ start: 0, end: 7 }],
  })

  it('uses native archived-only content matches and continues without repeating earlier hits', async () => {
    const signal = new AbortController().signal
    const search = vi.fn(async function* (request: SessionSearchStreamRequest) {
      const next = request.continuation === true
      yield { type: 'matches' as const, items: [next ? hit('b', 'response') : hit('a', 'thinking')] }
      yield { type: 'done' as const, available: true, complete: true, hasMore: !next }
    })
    const batch = vi.fn()
    const first = await searchArchivePage(search, 'Matched', new Map(), signal, batch)
    expect(search).toHaveBeenCalledWith({ query: 'Matched', archived: 'only' }, signal)
    expect(first.more).toBe(true)
    expect(batch).toHaveBeenCalledWith(first.hits)
    const second = await searchArchivePage(search, 'Matched', first.hits, signal, batch)
    expect(search).toHaveBeenLastCalledWith({ query: 'Matched', archived: 'only', seen: ['a'], expanded: true, continuation: true }, signal)
    expect([...second.hits.values()].map(item => item.field)).toEqual(['thinking', 'response'])
    expect(second.more).toBe(false)
  })

  it('only offers rows in the current archive, combining project, title and content matches', () => {
    const groups = groupArchivedSessions(['a', 'b', 'c', 'd'], [
      { workspaceId: 'w', title: 'Work', sessionIds: ['a'] },
    ], { b: { id: 'b', displayTitle: 'Network' } })
    const hits = new Map([['c', hit('c', 'prompt')], ['gone', hit('gone', 'response')]])
    const visible = filterArchivedGroups(groups, ' WORK ', hits, 'Unassigned')
    expect(visible.map(group => group.rows.map(row => row.sessionId))).toEqual([['a'], ['b', 'c']])
    expect(filterArchivedGroups(groups, '  ', hits, 'Unassigned')).toBe(groups)
  })

  it('distinguishes a missing index from incomplete coverage and stops obsolete searches', async () => {
    const controller = new AbortController()
    const search = (available: boolean) => async function* () {
      yield { type: 'done' as const, available, complete: !available, hasMore: false }
    }
    const run = (available: boolean) => searchArchivePage(search(available), 'word', new Map(), controller.signal, vi.fn())
    expect((await run(false)).status).toBe('unavailable')
    expect((await run(true)).status).toBe('incomplete')
    controller.abort()
    await expect(run(true)).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('archived session bulk mutations', () => {
  it('compares the complete archived list in Host order', () => {
    expect(sameArchivedSessionList(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameArchivedSessionList(['a', 'b'], ['b', 'a'])).toBe(false)
    expect(sameArchivedSessionList(['a'], ['a', 'b'])).toBe(false)
  })

  it('restores each permitted session and reports partial failures', async () => {
    const unarchiveSession = vi.fn(async (id: string) => { if (id === 'c') throw new Error('gone') })
    const outcome = await restoreArchivedSessions(['a', 'b', 'c'], {
      canUnarchive: id => id !== 'b',
      unarchiveSession,
    })
    expect(outcome.succeeded).toBe(1)
    expect(outcome.failed).toBe(2)
    expect(outcome.attempts).toEqual([
      { sessionId: 'a', ok: true },
      { sessionId: 'b', ok: false, permissionDenied: true },
      { sessionId: 'c', ok: false, error: 'gone' },
    ])
    expect(unarchiveSession.mock.calls.map(call => call[0])).toEqual(['a', 'c'])
  })

  it('checks each target again and does not count an unconfirmed deletion', async () => {
    const archived = new Set(['first', 'restored', 'missing'])
    const deleteSession = vi.fn(async (id: string) => {
      archived.delete('restored')
      return id === 'missing' ? [] : [id]
    })
    const outcome = await deleteArchivedSessions([...archived], { canDelete: id => archived.has(id), deleteSession })
    expect(deleteSession.mock.calls.map(call => call[0])).toEqual(['first', 'missing'])
    expect(outcome.succeeded).toBe(1)
    expect(outcome.failed).toBe(2)
  })

  it('deletes each allowed session and treats a returned descendant as already removed', async () => {
    const deleteSession = vi.fn(async (id: string) => {
      if (id === 'broken') throw new Error('busy')
      return id === 'root' ? ['root', 'child'] : [id]
    })
    const outcome = await deleteArchivedSessions(['root', 'child', 'broken', 'denied'], {
      canDelete: id => id !== 'denied',
      deleteSession,
    })
    expect(outcome.succeeded).toBe(2)
    expect(outcome.failed).toBe(2)
    expect(outcome.attempts).toEqual([
      { sessionId: 'root', ok: true },
      { sessionId: 'child', ok: true },
      { sessionId: 'broken', ok: false, error: 'busy' },
      { sessionId: 'denied', ok: false, permissionDenied: true },
    ])
    expect(deleteSession.mock.calls.map(call => call[0])).toEqual(['root', 'broken'])
  })
})
