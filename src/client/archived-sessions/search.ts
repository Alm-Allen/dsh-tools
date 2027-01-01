import { useEffect, useMemo, useState } from 'react'
import type { ISessions, SessionSearchItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type { ArchivedSessionGroup } from './model.ts'

type Search = ISessions['searchStream']
type Hits = ReadonlyMap<string, SessionSearchItem>
type SearchStatus = 'ready' | 'searching' | 'unavailable' | 'incomplete' | 'failed'
interface SearchResult {
  hits: Hits
  status: SearchStatus
  more: boolean
}

// 本地只补充会话名和项目名。正文匹配由宿主索引提供，结果必须仍在当前归档清单内。
export function filterArchivedGroups(
  groups: readonly ArchivedSessionGroup[], query: string, hits: Hits, unassigned: string,
): readonly ArchivedSessionGroup[] {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return groups
  return groups.flatMap(group => {
    if ((group.title ?? unassigned).toLowerCase().includes(keyword)) return [group]
    const rows = group.rows.filter(row => hits.has(row.sessionId) || row.name.toLowerCase().includes(keyword))
    return rows.length ? [{ ...group, rows }] : []
  })
}

export async function searchArchivePage(
  search: Search, query: string, before: Hits, signal: AbortSignal, onBatch: (hits: Hits) => void,
): Promise<SearchResult> {
  const seen = [...before.values()].map(item => item.sessionId)
  const hits = new Map(before)
  const frames = search({
    query, archived: 'only',
    ...(seen.length ? { expanded: true, seen, continuation: true } : {}),
  }, signal)
  for await (const frame of frames) {
    signal.throwIfAborted()
    if (frame.type === 'done') {
      return {
        hits,
        more: frame.hasMore && hits.size > before.size,
        status: !frame.available ? 'unavailable' : frame.complete ? 'ready' : 'incomplete',
      }
    }
    for (const item of frame.items) hits.set(item.sessionId, item)
    onBatch(new Map(hits))
  }
  return { hits, more: false, status: 'failed' }
}

const noHits: Hits = new Map()

export function useArchiveSearch(search: Search, query: string, archivedIds: readonly SessionId[]) {
  const scope = useMemo(() => ({ query, archivedIds }), [query, archivedIds])
  const [page, setPage] = useState<{ scope: typeof scope; before: Hits }>()
  const [result, setResult] = useState<SearchResult & { scope: typeof scope }>()
  const active = query.length > 0 && archivedIds.length > 0
  useEffect(() => {
    if (!active) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const before = page?.scope === scope ? page.before : noHits
    const publish = (next: SearchResult): void => {
      if (!controller.signal.aborted) setResult({ ...next, scope })
    }
    const preview = (hits: Hits): void => publish({ hits, status: 'searching', more: false })
    preview(before)
    const timer = window.setTimeout(() => {
      void searchArchivePage(search, query, before, controller.signal, preview)
        .then(publish, () => publish({ hits: before, status: 'failed', more: false }))
    }, before.size ? 0 : 150)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [active, scope, page, query, search])
  const current = result?.scope === scope ? result : undefined
  return {
    hits: current?.hits ?? noHits,
    status: current?.status ?? (active ? 'searching' : 'ready'),
    more: current?.more ?? false,
    loadMore: () => setPage({ scope, before: current?.hits ?? noHits }),
    retry: () => setPage({ scope, before: noHits }),
  }
}
