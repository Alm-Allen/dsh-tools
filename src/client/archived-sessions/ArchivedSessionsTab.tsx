import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  Button, Checkbox, IconChevronDownOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, Input, Menu, Modal, RiskConfirmation, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  ARCHIVED_SESSIONS_NO_WORKSPACE,
  type ArchivedSessionsMutationAction,
  type ArchivedSessionsMutationRequest,
  type ArchivedSessionsPageDto,
  type ArchivedSessionsQueryDto,
  type ArchivedSessionsSort,
} from '../../shared/archived-sessions.ts'
import { ArchivedSessionsChangedError, loadArchivedSessions, requestArchivedSessionsMutation } from './api.ts'
import type { ArchivedSessionsLocaleKey } from './locales.ts'
import { errorMessage, groupArchivedSessionsByWorkspace, removeArchivedSessionsFromPage, scheduleArchivedSessionsSearch } from './query.ts'

export interface ArchivedSessionsTabProps {
  readonly t: (key: ArchivedSessionsLocaleKey, params?: Record<string, string>) => string
}

type Tone = 'success' | 'error' | 'warning'

interface Notice {
  readonly tone: Tone
  readonly text: string
}

type OpenMenu = 'workspace' | 'sort' | 'pageSize' | null

const PAGE_SIZE_OPTIONS = [10, 20, 50] as const

const SORT_LABELS: Record<ArchivedSessionsSort, ArchivedSessionsLocaleKey> = {
  'updated-desc': 'sortUpdatedDesc',
  'updated-asc': 'sortUpdatedAsc',
  'created-desc': 'sortCreatedDesc',
  'created-asc': 'sortCreatedAsc',
  'name-asc': 'sortNameAsc',
}

const rootStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-primary)', display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0, width: '100%',
}
const headingStyle: CSSProperties = { alignItems: 'flex-start', display: 'flex', flexDirection: 'column', gap: 4 }
const titleStyle: CSSProperties = { fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: '28px', margin: 0 }
const descriptionStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, lineHeight: '20px', margin: 0 }
const panelStyle: CSSProperties = {
  background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2))',
  border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))',
  borderRadius: 'var(--dsw-radius-xl)', boxSizing: 'border-box', minWidth: 0, overflow: 'hidden',
}
const panelHeadStyle: CSSProperties = { alignItems: 'center', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: '4px 8px', minHeight: 44, padding: '6px 10px 8px' }
const searchStyle: CSSProperties = { flex: '1 1 180px', minWidth: 120 }
const searchInputStyle: CSSProperties = { width: '100%' }
const toolbarActionStyle: CSSProperties = { alignItems: 'center', display: 'inline-flex', flexWrap: 'wrap', gap: 2, marginLeft: 'auto' }
const summaryBarStyle: CSSProperties = { alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)', display: 'flex', flexWrap: 'wrap', fontSize: 11, gap: '4px 10px', lineHeight: '16px', minHeight: 26, padding: '6px 12px 2px' }
const countStyle: CSSProperties = { flex: 'none', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const noticeStyle: CSSProperties = { borderRadius: 'var(--dsw-radius-md)', fontSize: 13, lineHeight: '20px', margin: '0 10px 8px', padding: '8px 12px' }
const listStyle: CSSProperties = { display: 'flex', flexDirection: 'column', listStyle: 'none', margin: 0, padding: 0 }
const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }
const groupHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', gap: 6, minHeight: 26, padding: '5px 12px 1px' }
const groupLabelStyle: CSSProperties = { alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex', fontSize: 11, fontWeight: 500, gap: 5, lineHeight: '16px' }
const groupCountStyle: CSSProperties = { color: 'var(--dsw-alias-label-caption)', fontSize: 11, fontVariantNumeric: 'tabular-nums', lineHeight: '16px' }
const rowStyle: CSSProperties = { alignItems: 'flex-start', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', padding: '9px 12px' }
const rowMainStyle: CSSProperties = { display: 'flex', flex: '1 1 300px', flexDirection: 'column', gap: 4, minWidth: 0 }
const rowMetaStyle: CSSProperties = { alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)', display: 'flex', flexWrap: 'wrap', fontSize: 11, gap: '2px 10px', lineHeight: '16px' }
const rowActionsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 2, justifyContent: 'flex-end' }
const selectionStyle: CSSProperties = { alignItems: 'center', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: 8, minHeight: 38, padding: '6px 12px' }
const spacerStyle: CSSProperties = { flex: 1 }
const emptyStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexDirection: 'column', gap: 4, padding: '32px 12px', textAlign: 'center' }
const paginationStyle: CSSProperties = { alignItems: 'center', borderTop: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', padding: '7px 10px' }
const pageButtonsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 2 }

const formatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format

function noticeBackground(tone: Tone): CSSProperties {
  if (tone === 'error') return { background: 'var(--dsw-alias-state-error-tertiary, var(--dsw-alias-bg-module-platform))', color: 'var(--dsw-alias-state-error-primary)' }
  if (tone === 'warning') return { background: 'var(--dsw-alias-state-warn-tertiary)', color: 'var(--dsw-alias-state-warn-primary)' }
  return { background: 'var(--dsw-alias-state-success-tertiary)', color: 'var(--dsw-alias-state-success-primary)' }
}

/** 工具箱插件配置页的「已归档会话」页面：服务端过滤分页，客户端只保留查询条件与选择。 */
export function ArchivedSessionsTab(props: ArchivedSessionsTabProps): React.JSX.Element {
  const { t } = props
  const [searchText, setSearchText] = useState('')
  const [keyword, setKeyword] = useState('')
  const [workspaceFilter, setWorkspaceFilter] = useState('')
  const [sort, setSort] = useState<ArchivedSessionsSort>('updated-desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [snapshot, setSnapshot] = useState<ArchivedSessionsPageDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const refreshNext = useRef(false)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set())
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null)
  const [busy, setBusy] = useState<ArchivedSessionsMutationAction | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<readonly string[] | null>(null)
  const [deleteAllTarget, setDeleteAllTarget] = useState<Pick<ArchivedSessionsPageDto, 'archiveVersion' | 'totalArchived'> | null>(null)
  const [deleteAllAcknowledged, setDeleteAllAcknowledged] = useState(false)

  const searchPending = searchText.trim() !== keyword
  const pageItems = snapshot?.items ?? []
  const loadingTitles = snapshot?.loadingTitles === true
  const selectionDisabled = busy !== null || loading || (loadingTitles && pageItems.some(item => item.available && item.name === null))
  const pageSelectedCount = pageItems.filter(item => selectedIds.has(item.sessionId)).length
  const pageAllSelected = pageItems.length > 0 && pageSelectedCount === pageItems.length
  const hasFilters = searchText !== '' || keyword !== '' || workspaceFilter !== '' || sort !== 'updated-desc'

  useEffect(() => {
    const nextKeyword = searchText.trim()
    if (nextKeyword === keyword) return
    return scheduleArchivedSessionsSearch(nextKeyword, () => {
      setKeyword(nextKeyword)
      setPage(1)
      setSelectedIds(new Set())
      setNotice(null)
    })
  }, [searchText, keyword])

  useEffect(() => {
    const controller = new AbortController()
    const query: ArchivedSessionsQueryDto = { keyword, workspaceId: workspaceFilter, page, pageSize, sort }
    setLoading(true)
    setLoadError(null)
    const refresh = refreshNext.current
    refreshNext.current = false
    void loadArchivedSessions(query, controller.signal, {
      refresh,
      onPreview: value => {
        setSnapshot(value)
        setLoading(false)
      },
    }).then(value => {
      if (controller.signal.aborted) return
      setSnapshot(value)
      if (value.page !== page) setPage(value.page)
    }, (error: unknown) => {
      if (controller.signal.aborted) return
      setSnapshot(null)
      setSelectedIds(new Set())
      setLoadError(errorMessage(error))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => { controller.abort() }
  }, [keyword, workspaceFilter, page, pageSize, sort, reloadToken])

  const refreshList = (): void => {
    refreshNext.current = true
    setReloadToken(value => value + 1)
  }

  const resetFilters = (): void => {
    setSearchText('')
    setKeyword('')
    setWorkspaceFilter('')
    setSort('updated-desc')
    setPage(1)
    setSelectedIds(new Set())
    setNotice(null)
  }

  const clearSearch = (): void => {
    setSearchText('')
    setKeyword('')
    setPage(1)
    setSelectedIds(new Set())
    setNotice(null)
  }

  const togglePageSelection = (checked: boolean): void => {
    setSelectedIds(previous => {
      const next = new Set(previous)
      for (const item of pageItems) {
        if (checked) next.add(item.sessionId)
        else next.delete(item.sessionId)
      }
      return next
    })
  }

  const toggleSelection = (sessionId: string, checked: boolean): void => {
    setSelectedIds(previous => {
      const next = new Set(previous)
      if (checked) next.add(sessionId)
      else next.delete(sessionId)
      return next
    })
  }

  const runMutation = async (request: ArchivedSessionsMutationRequest): Promise<void> => {
    const { action } = request
    if (busy !== null || (action !== 'deleteAll' && request.sessionIds.length === 0)) return
    setBusy(action)
    setNotice(null)
    try {
      const value = await requestArchivedSessionsMutation(request)
      const failed = value.results.filter(result => !result.ok)
      const warnings = value.results.filter(result => result.ok && result.warning !== undefined)
      if (value.failed === 0 && warnings.length === 0) {
        setNotice({ tone: 'success', text: t(action === 'restore' ? 'restoreSuccess' : 'deleteSuccess', { count: String(value.succeeded) }) })
      } else if (value.succeeded === 0) {
        setNotice({ tone: 'error', text: t('mutationFailed', { message: failed[0]?.error ?? 'unknown' }) })
      } else if (value.failed === 0) {
        setNotice({ tone: 'warning', text: t('mutationWarning', { message: warnings[0]?.warning ?? '' }) })
      } else {
        const issues = action === 'deleteAll' ? failed.slice(0, 5) : [...failed, ...warnings]
        const details = issues.map(result => `${result.sessionId}：${result.error ?? result.warning ?? ''}`).join('；')
        setNotice({ tone: 'error', text: t('mutationPartial', { succeeded: String(value.succeeded), failed: String(value.failed), details }) })
      }
      if (action === 'deleteAll' && value.succeeded > 0) {
        setSelectedIds(new Set())
        setPage(1)
      } else if (value.succeeded > 0) {
        const succeeded = new Set(value.results.filter(result => result.ok).map(result => result.sessionId))
        setSelectedIds(previous => new Set([...previous].filter(sessionId => !succeeded.has(sessionId))))
        setSnapshot(previous => previous === null ? null : removeArchivedSessionsFromPage(previous, succeeded))
      }
      setReloadToken(value => value + 1)
    } catch (error) {
      if (error instanceof ArchivedSessionsChangedError) {
        setNotice({ tone: 'warning', text: t('archiveChanged') })
        setSelectedIds(new Set())
        setReloadToken(value => value + 1)
        return
      }
      if (action === 'deleteAll') setReloadToken(value => value + 1)
      setNotice({ tone: 'error', text: t('mutationFailed', { message: errorMessage(error) }) })
    } finally {
      setBusy(null)
    }
  }

  const confirmDelete = (): void => {
    const ids = confirmDeleteIds
    setConfirmDeleteIds(null)
    if (ids !== null) void runMutation({ action: 'delete', sessionIds: ids })
  }

  const confirmDeleteAll = (): void => {
    if (!deleteAllTarget || !deleteAllAcknowledged || busy !== null) return
    setDeleteAllTarget(null)
    void runMutation({ action: 'deleteAll', ...deleteAllTarget })
  }

  const workspaceLabel = workspaceFilter === ''
    ? t('allWorkspaces')
    : workspaceFilter === ARCHIVED_SESSIONS_NO_WORKSPACE
      ? t('noWorkspace')
      : snapshot?.workspaces.find(workspace => workspace.id === workspaceFilter)?.title ?? t('workspaceFilter')
  const confirmDeleteName = confirmDeleteIds?.length === 1
    ? snapshot?.items.find(item => item.sessionId === confirmDeleteIds[0])
    : undefined
  const confirmDescription = confirmDeleteIds === null
    ? undefined
    : confirmDeleteIds.length === 1 && confirmDeleteName !== undefined
      ? t('dialogDeleteSingleDesc', { name: confirmDeleteName.name ?? t('untitled') })
      : t('dialogDeleteDesc', { count: String(confirmDeleteIds.length) })

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    setKeyword(searchText.trim())
    setPage(1)
    setSelectedIds(new Set())
    setNotice(null)
  }

  const workspaceItems = [
    { id: '', label: t('allWorkspaces') },
    { id: ARCHIVED_SESSIONS_NO_WORKSPACE, label: t('noWorkspace') },
    ...(snapshot?.workspaces ?? []).map(workspace => ({ id: workspace.id, label: workspace.title })),
  ]
  const sortItems = (Object.keys(SORT_LABELS) as ArchivedSessionsSort[]).map(id => ({ id, label: t(SORT_LABELS[id]) }))
  const pageSizeItems = PAGE_SIZE_OPTIONS.map(size => ({ id: String(size), label: t('pageSizeOption', { size: String(size) }) }))

  const groupedItems = useMemo(() => groupArchivedSessionsByWorkspace(pageItems), [pageItems])

  return (
    <div style={rootStyle} data-archived-sessions-tab>
      <div style={headingStyle}>
        <h2 style={titleStyle}>{t('title')}</h2>
        <p style={descriptionStyle}>{t('description')}</p>
      </div>

      <div style={panelStyle}>
        <div style={panelHeadStyle} role="search" aria-label={t('filtersLabel')}>
          <div style={searchStyle}>
            <Input type="search" value={searchText} icon={<IconSearchOutlineRegular size={14} />} style={searchInputStyle}
              aria-label={t('searchLabel')} placeholder={t('searchPlaceholder')}
              onChange={event => { setSearchText(event.target.value) }} onKeyDown={onSearchKeyDown} />
          </div>
          <Menu open={openMenu === 'workspace'} onClose={() => { setOpenMenu(null) }} portal autoFocus align="start"
            selectedId={workspaceFilter} items={workspaceItems}
            onSelect={id => { setWorkspaceFilter(id); setPage(1); setSelectedIds(new Set()); setOpenMenu(null); setNotice(null) }}
            anchor={<Button variant="ghost" size="sm" aria-label={t('workspaceFilter')} aria-haspopup="menu" aria-expanded={openMenu === 'workspace'} onClick={() => { setOpenMenu(openMenu === 'workspace' ? null : 'workspace') }}>
              <span>{workspaceLabel}</span><IconChevronDownOutlineRegular size={12} aria-hidden="true" />
            </Button>} />
          <Menu open={openMenu === 'sort'} onClose={() => { setOpenMenu(null) }} portal autoFocus align="end"
            selectedId={sort} items={sortItems}
            onSelect={id => { setSort(id as ArchivedSessionsSort); setPage(1); setSelectedIds(new Set()); setOpenMenu(null); setNotice(null) }}
            anchor={<Button variant="ghost" size="sm" aria-label={t('sortLabel')} aria-haspopup="menu" aria-expanded={openMenu === 'sort'} onClick={() => { setOpenMenu(openMenu === 'sort' ? null : 'sort') }}>
              <span>{t(SORT_LABELS[sort])}</span><IconChevronDownOutlineRegular size={12} aria-hidden="true" />
            </Button>} />
          <div style={toolbarActionStyle}>
            <Button variant="ghost" size="sm" disabled={!hasFilters || loading} onClick={resetFilters}>{t('resetFilters')}</Button>
            <Button variant="ghost" size="sm" icon={<IconRefreshOutlineRegular size={14} />} disabled={loading || busy !== null}
              onClick={refreshList}>{t('refresh')}</Button>
          </div>
        </div>
        {searchPending && <span style={{ ...metaStyle, padding: '4px 12px 0' }} role="status">{t('searchPending')}</span>}

        <div style={summaryBarStyle} aria-live="polite">
          <span style={countStyle}>
            {snapshot === null ? '' : snapshot.total === snapshot.totalArchived
              ? t('totalSummary', { total: String(snapshot.totalArchived) })
              : t('filteredSummary', { total: String(snapshot.total), all: String(snapshot.totalArchived) })}
            {loading && snapshot !== null ? ' ' + t('loading') : ''}
            {!loading && !loadError && loadingTitles ? ' ' + t('loadingTitles') : ''}
          </span>
        </div>

        {loadError !== null && <p style={{ ...noticeStyle, ...noticeBackground('error') }} role="alert">
          {t('loadFailed', { message: loadError })}
        </p>}
        {loadError !== null && <div style={{ padding: '0 12px 8px' }}><Button variant="outline" size="sm" onClick={refreshList}>{t('retry')}</Button></div>}
        {snapshot?.incompleteTitles && !loading && <p style={{ ...noticeStyle, ...noticeBackground('warning') }} role="status">{t('incompleteTitles')}</p>}
        {loading && snapshot === null && <p style={{ ...metaStyle, padding: '0 12px 8px' }} role="status">{t('loading')}</p>}
        {busy === 'deleteAll' && <p style={{ ...metaStyle, padding: '0 12px 8px' }} role="status">{t('deletingAll')}</p>}
        {notice !== null && <p style={{ ...noticeStyle, ...noticeBackground(notice.tone) }} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>}

        {snapshot !== null && snapshot.total === 0 && !snapshot.incompleteTitles && <div style={emptyStyle} role="status">
          <strong>{snapshot.totalArchived === 0 ? t('noArchived') : t('noMatches')}</strong>
          <span style={metaStyle}>{snapshot.totalArchived === 0 ? t('noArchivedHint') : t('noMatchesHint')}</span>
        </div>}

        {snapshot !== null && snapshot.totalArchived > 0 && (
          <div style={selectionStyle}>
            <Checkbox checked={pageAllSelected} indeterminate={pageSelectedCount > 0 && !pageAllSelected}
              label={t('selectPage')} disabled={selectionDisabled || pageItems.length === 0} onChange={togglePageSelection} />
            <span style={metaStyle}>{t('selectedCount', { count: String(selectedIds.size) })}</span>
            <span style={spacerStyle} />
            <Button variant="outline" size="sm" disabled={selectionDisabled || selectedIds.size === 0}
              onClick={() => { void runMutation({ action: 'restore', sessionIds: [...selectedIds] }) }}>
              {t('batchRestore', { count: String(selectedIds.size) })}
            </Button>
            <Button variant="primary" size="sm" disabled={selectionDisabled || selectedIds.size === 0}
              onClick={() => { if (busy === null) setConfirmDeleteIds([...selectedIds]) }}>
              {t('batchDelete', { count: String(selectedIds.size) })}
            </Button>
            <Button variant="outline" size="sm" disabled={busy !== null || loading || searchPending || loadingTitles}
              onClick={() => {
                setDeleteAllAcknowledged(false)
                setDeleteAllTarget({ archiveVersion: snapshot.archiveVersion, totalArchived: snapshot.totalArchived })
              }}>
              {t('deleteAll', { count: String(snapshot.totalArchived) })}
            </Button>
          </div>
        )}

        {snapshot !== null && snapshot.total > 0 && <>
          <div style={listStyle} aria-busy={loading}>
            {groupedItems.map(group => <section key={group.key} style={groupStyle} data-archived-sessions-group>
              <div style={groupHeadStyle}>
                <span style={groupLabelStyle}>{group.title ?? t('noWorkspaceValue')}</span>
                <span style={groupCountStyle}>{t('groupCount', { count: String(group.items.length) })}</span>
              </div>
              <ul style={listStyle}>
                {group.items.map(item => {
                  const loadingName = loadingTitles && item.available && item.name === null
                  let name = item.name ?? t('untitled')
                  if (loadingName) name = t('loadingTitle')
                  if (item.titleReadFailed) name = t('titleUnavailable')
                  const rowDisabled = busy !== null || loading || loadingName
                  const checked = selectedIds.has(item.sessionId)
                  return <li key={item.sessionId} style={checked ? { ...rowStyle, background: 'var(--dsw-alias-interactive-bg-hover)' } : rowStyle} data-session-id={item.sessionId}>
                    <div style={rowMainStyle}>
                      <Checkbox checked={checked} label={name} title={t('selectSession', { name })}
                        disabled={rowDisabled} onChange={next => { toggleSelection(item.sessionId, next) }} />
                      <div style={rowMetaStyle}>
                        {item.createdAt !== null && <span>{t('createdAtText', { time: formatTime(item.createdAt) })}</span>}
                        {item.updatedAt !== null && <span>{t('updatedAtText', { time: formatTime(item.updatedAt) })}</span>}
                        {!item.available && <Tag tone="danger">{t('missingRecord')}</Tag>}
                        <span title={item.sessionId}>{item.sessionId}</span>
                      </div>
                    </div>
                    <div style={rowActionsStyle}>
                      <Button variant="ghost" size="sm" disabled={rowDisabled} aria-label={t('restoreAria', { name })}
                        onClick={() => { void runMutation({ action: 'restore', sessionIds: [item.sessionId] }) }}>{t('restore')}</Button>
                      <Button variant="ghost" size="sm" disabled={rowDisabled} aria-label={t('deleteAria', { name })}
                        onClick={() => { if (busy === null) setConfirmDeleteIds([item.sessionId]) }}>{t('delete')}</Button>
                    </div>
                  </li>
                })}
              </ul>
            </section>)}
          </div>
          <div style={paginationStyle}>
            <span style={metaStyle}>{t('pageSummary', { page: String(snapshot.page), pageCount: String(snapshot.pageCount) })}</span>
            <div style={pageButtonsStyle}>
              <Button variant="ghost" size="sm" disabled={loading || busy !== null || snapshot.page <= 1} onClick={() => { setPage(1) }}>{t('pageFirst')}</Button>
              <Button variant="ghost" size="sm" disabled={loading || busy !== null || snapshot.page <= 1} onClick={() => { setPage(snapshot.page - 1) }}>{t('pagePrev')}</Button>
              <Button variant="ghost" size="sm" disabled={loading || busy !== null || snapshot.page >= snapshot.pageCount} onClick={() => { setPage(snapshot.page + 1) }}>{t('pageNext')}</Button>
              <Button variant="ghost" size="sm" disabled={loading || busy !== null || snapshot.page >= snapshot.pageCount} onClick={() => { setPage(snapshot.pageCount) }}>{t('pageLast')}</Button>
              <Menu open={openMenu === 'pageSize'} onClose={() => { setOpenMenu(null) }} portal autoFocus align="end"
                selectedId={String(pageSize)} items={pageSizeItems}
                onSelect={id => { setPageSize(Number(id)); setPage(1); setOpenMenu(null); setNotice(null) }}
                anchor={<Button variant="ghost" size="sm" aria-label={t('pageSizeLabel')} aria-haspopup="menu" aria-expanded={openMenu === 'pageSize'} onClick={() => { setOpenMenu(openMenu === 'pageSize' ? null : 'pageSize') }}>
                  <span>{t('pageSizeOption', { size: String(pageSize) })}</span><IconChevronDownOutlineRegular size={12} aria-hidden="true" />
                </Button>} />
            </div>
          </div>
        </>}
      </div>

      {deleteAllTarget !== null && <RiskConfirmation
        open
        title={t('deleteAllTitle')}
        description={t('deleteAllDesc', { count: String(deleteAllTarget.totalArchived) })}
        acknowledgeLabel={t('deleteAllAcknowledge')}
        cancelLabel={t('dialogCancel')}
        closeLabel={t('dialogClose')}
        confirmLabel={t('dialogConfirmCount', { count: String(deleteAllTarget.totalArchived) })}
        acknowledged={deleteAllAcknowledged}
        disabled={busy !== null}
        onAcknowledgedChange={setDeleteAllAcknowledged}
        onCancel={() => setDeleteAllTarget(null)}
        onConfirm={confirmDeleteAll}
      />}

      <Modal open={confirmDeleteIds !== null} onClose={() => { if (busy === null) setConfirmDeleteIds(null) }}
        title={t('dialogTitle')} description={confirmDescription} tone="warning" closeLabel={t('dialogClose')}
        footer={<>
          <Button variant="outline" size="md" disabled={busy !== null} onClick={() => { setConfirmDeleteIds(null) }}>{t('dialogCancel')}</Button>
          <Button variant="primary" size="md" disabled={busy !== null} onClick={confirmDelete}>
            {confirmDeleteIds !== null && confirmDeleteIds.length > 1
              ? t('dialogConfirmCount', { count: String(confirmDeleteIds.length) })
              : t('dialogConfirm')}
          </Button>
        </>} />
    </div>
  )
}
