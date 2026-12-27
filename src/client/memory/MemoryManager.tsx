import { useEffect, useId, useMemo, useState, type CSSProperties } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEditOutlineRegular, IconSearchOutlineRegular, IconTrashOutlineRegular, Input, Menu, Modal, SegmentedControl, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import {
  MEMORY_KIND_VALUES,
  MEMORY_MANAGEMENT_PAGE_SIZE,
  WORK_HISTORY_TAG,
  type MemoryKindDto, type MemoryManagementListDto, type MemoryManagementMutation, type MemoryRecordDto, type MemoryProjectSummaryDto, type MemorySearchMode,
} from '../../shared/memory-contracts.ts'
import { loadMemoryManagement, loadMemoryProjects, mutateMemory } from './management-api.ts'
import type { MemoryLocaleKey } from './locales.ts'
import { DEFAULT_MEMORY_KIND_FILTER, getMemoryRecordSummary, groupMemoryRecordsByKind, hasMemorySearchQuery, memoryPageCount, memoryPageOffset, splitMemoryTags, toggleMemoryKindFilter } from './view-model.ts'
import { MemoryTransferPanel } from './MemoryTransferPanel.tsx'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

export interface MemoryManagerProps {
  readonly t: Translate
  readonly onSuccess: (text: string) => void
  readonly pickDirectory?: () => Promise<string | null>
}

interface EditDraft {
  readonly revision: number
  readonly id: string
  readonly kind: MemoryKindDto
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tags: string
}

const pageStyle: CSSProperties = { color: 'var(--dsw-alias-label-primary)', display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0, width: '100%' }
const headingStyle: CSSProperties = { alignItems: 'flex-start', display: 'flex', flexDirection: 'column', gap: 4 }
const titleStyle: CSSProperties = { fontSize: 20, fontWeight: 600, letterSpacing: '-0.01em', lineHeight: '28px', margin: 0 }
const descriptionStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, lineHeight: '20px', margin: 0 }
const panelStyle: CSSProperties = { background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2))', border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))', borderRadius: 'var(--dsw-radius-xl)', boxSizing: 'border-box', minWidth: 0, overflow: 'hidden' }
const panelHeadStyle: CSSProperties = { alignItems: 'center', borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: '4px 8px', minHeight: 44, padding: '6px 10px 8px' }
const countStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', flex: 'none', fontSize: 11, fontVariantNumeric: 'tabular-nums', lineHeight: '16px', whiteSpace: 'nowrap' }
const searchBoxStyle: CSSProperties = { alignItems: 'center', display: 'flex', flex: '1 1 180px', gap: 6, minWidth: 0 }
const searchInputStyle: CSSProperties = { width: '100%' }
const toolbarStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 8px', padding: '8px 12px', borderTop: '0.5px solid var(--dsw-alias-border-l2)' }
const spacerStyle: CSSProperties = { flex: 1 }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const listStyle: CSSProperties = { display: 'flex', flexDirection: 'column', listStyle: 'none', margin: 0, padding: 0 }
const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }
const groupHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', gap: 6, minHeight: 26, padding: '5px 12px 1px' }
const groupLabelStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, fontWeight: 500, lineHeight: '16px' }
const groupCountStyle: CSSProperties = { color: 'var(--dsw-alias-label-caption)', fontSize: 11, fontVariantNumeric: 'tabular-nums', lineHeight: '16px' }
const recordStyle: CSSProperties = { borderBottom: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexDirection: 'column', gap: 5, padding: '9px 12px' }
const paginationStyle: CSSProperties = { alignItems: 'center', borderTop: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', padding: '7px 12px' }
const pageButtonsStyle: CSSProperties = { display: 'flex', gap: 4 }
const recordHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const recordTitleStyle: CSSProperties = { alignItems: 'center', background: 'transparent', border: 0, color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', display: 'flex', flex: '1 1 200px', font: 'inherit', fontSize: 13, fontWeight: 500, gap: 4, lineHeight: '18px', minWidth: 0, padding: 0, textAlign: 'left' }
const recordTitleTextStyle: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const recordChevronStyle: CSSProperties = { display: 'inline-flex', flex: 'none' }
const recordSummaryStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', margin: 0, whiteSpace: 'pre-wrap' }
const recordContentStyle: CSSProperties = { background: 'var(--dsw-alias-bg-module-platform)', borderRadius: 'var(--dsw-radius-md)', color: 'var(--dsw-alias-label-primary)', fontSize: 12, lineHeight: '18px', margin: '2px 0 0', padding: '8px 10px', whiteSpace: 'pre-wrap' }
const recordFooterStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 8px', minWidth: 0 }
const recordActionsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const recordIconButtonStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', padding: 0, width: 28 }
const recordTimeStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' }
const tagListStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 4 }
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const fieldLabelStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' }
const textAreaStyle: CSSProperties = { background: 'transparent', border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13, lineHeight: '20px', minHeight: 120, padding: 8, resize: 'vertical', width: '100%' }
const emptyStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexDirection: 'column', gap: 4, padding: '32px 12px', textAlign: 'center' }

const formatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function projectDisplayName(t: Translate, project: MemoryProjectSummaryDto): string {
  return project.rootPath ?? t('unknownProject') + ' (' + project.projectKey.slice(0, 8) + ')'
}

function searchModeHint(t: Translate, mode: MemorySearchMode): string {
  return mode === 'fulltext' ? t('fulltextHint') : t('vectorHint')
}

const STATUS_LABEL_KEYS: Record<MemoryRecordDto['status'], MemoryLocaleKey> = {
  active: 'statusActive', needs_review: 'statusReview', conflicted: 'statusConflict', superseded: 'statusSuperseded',
}

const KIND_LABEL_KEYS: Record<MemoryKindDto, MemoryLocaleKey> = {
  fact: 'kindFact', decision: 'kindDecision', preference: 'kindPreference', reference: 'kindReference', note: 'kindNote', 'work-history': 'workHistoryTag',
}

export function MemoryManager({ t, onSuccess, pickDirectory }: MemoryManagerProps): React.JSX.Element {
  const searchModeId = useId()
  const [projects, setProjects] = useState<readonly MemoryProjectSummaryDto[] | null>(null)
  const [projectsError, setProjectsError] = useState<string | null>(null)
  const [projectKey, setProjectKey] = useState('')
  const [projectsToken, setProjectsToken] = useState(0)
  const [searchText, setSearchText] = useState('')
  const [query, setQuery] = useState('')
  const [searchMode, setSearchMode] = useState<MemorySearchMode>('fulltext')
  const [kinds, setKinds] = useState<readonly MemoryKindDto[]>(DEFAULT_MEMORY_KIND_FILTER)
  const [snapshot, setSnapshot] = useState<MemoryManagementListDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [page, setPage] = useState(1)
  const [openMenu, setOpenMenu] = useState<'project' | 'kind' | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [editing, setEditing] = useState<EditDraft | null>(null)
  const [editError, setEditError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<MemoryRecordDto | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setProjectsError(null)
    void loadMemoryProjects(controller.signal).then(value => {
      if (controller.signal.aborted) return
      setProjects(value)
      setProjectKey(current => value.some(project => project.projectKey === current) ? current : (value[0]?.projectKey ?? ''))
    }, (error: unknown) => {
      if (!controller.signal.aborted) setProjectsError(errorText(error))
    })
    return () => { controller.abort() }
  }, [projectsToken])

  useEffect(() => {
    if (projectKey === '') { setSnapshot(null); return }
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    const effectiveMode: MemorySearchMode = query === '' ? 'list' : searchMode
    void loadMemoryManagement({
      projectKey,
      ...(query === '' ? {} : { query }),
      mode: effectiveMode,
      kinds,
      limit: MEMORY_MANAGEMENT_PAGE_SIZE,
      offset: memoryPageOffset(page),
    }, controller.signal).then(value => {
      if (!controller.signal.aborted) setSnapshot(value)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoadError(errorText(error))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => { controller.abort() }
  }, [projectKey, query, searchMode, kinds, reloadToken, page])

  const groups = useMemo(() => groupMemoryRecordsByKind(snapshot?.records ?? []), [snapshot])
  const pageCount = snapshot === null ? 1 : memoryPageCount(snapshot.total)

  useEffect(() => {
    if (snapshot !== null && page > pageCount) setPage(pageCount)
  }, [page, pageCount, snapshot])
  const currentProject = projects?.find(project => project.projectKey === projectKey)
  const projectLabel = currentProject === undefined ? t('project') : projectDisplayName(t, currentProject)
  const allKindsSelected = kinds.length === MEMORY_KIND_VALUES.length
  const defaultKindsSelected = kinds.length === DEFAULT_MEMORY_KIND_FILTER.length && DEFAULT_MEMORY_KIND_FILTER.every(value => kinds.includes(value))
  const kindLabel = allKindsSelected ? t('allKinds') : defaultKindsSelected ? t('kindFilterDefault') : t('kindFilterCount', { count: String(kinds.length) })
  const kindItems = MEMORY_KIND_VALUES.map(value => ({ id: value, label: t(KIND_LABEL_KEYS[value]) }))
  const projectItems = (projects ?? []).map(project => ({ id: project.projectKey, label: projectDisplayName(t, project) + ' · ' + String(project.count) }))
  const searchModeAvailable = hasMemorySearchQuery(searchText, query)
  const searchModeOptions = [
    { value: 'fulltext' as const, label: t('modeFulltext') },
    { value: 'vector' as const, label: t('modeVector') },
  ]

  const submitSearch = (): void => {
    setQuery(searchText.trim())
    setPage(1)
    setExpandedId(null)
    setActionError(null)
  }

  const refresh = (): void => { setReloadToken(value => value + 1); setProjectsToken(value => value + 1) }

  const runMutation = async (mutation: MemoryManagementMutation): Promise<void> => {
    if (busy) return
    setBusy(true)
    setActionError(null)
    setEditError(null)
    try {
      const value = await mutateMemory(projectKey, mutation)
      if (value.action === 'update') {
        setEditing(null)
        onSuccess(t('saved'))
      }
      if (value.action === 'delete') {
        if (value.deleted) onSuccess(t('deleted'))
        else setActionError(t('alreadyDeleted'))
      }
      if (value.action === 'clear') onSuccess(t('cleared', { count: String(value.cleared ?? 0) }))
      if (value.action === 'reindex') onSuccess(t('reindexed', { count: String(value.reindexed ?? 0) }))
      refresh()
    } catch (error) {
      if (mutation.action === 'update') setEditError(errorText(error))
      else setActionError(t('actionFailed', { message: errorText(error) }))
    } finally { setBusy(false) }
  }

  const openEdit = (record: MemoryRecordDto): void => {
    setEditError(null)
    setEditing({ id: record.id, revision: record.revision, kind: record.kind, title: record.title, summary: record.summary, content: record.content, tags: record.tags.join(', ') })
  }

  const saveEdit = async (): Promise<void> => {
    if (editing === null) return
    await runMutation({ action: 'update', ...editing, tags: splitMemoryTags(editing.tags) })
  }

  const doDelete = async (): Promise<void> => {
    const record = confirmDelete
    setConfirmDelete(null)
    if (record !== null) await runMutation({ action: 'delete', id: record.id, revision: record.revision })
  }

  const doClear = async (): Promise<void> => {
    setConfirmClear(false)
    await runMutation({ action: 'clear' })
  }

  return (
    <div style={pageStyle} data-memory-manager>
      <div style={headingStyle}>
        <h2 style={titleStyle}>{t('title')}</h2>
        <p style={descriptionStyle}>{t('description')}</p>
      </div>

      {projects === null && projectsError === null && <p style={metaStyle} role="status">{t('loading')}</p>}
      {projectsError !== null && <p style={errorStyle} role="alert">{t('loadFailed', { message: projectsError })}</p>}
      {projectsError !== null && <div><Button variant="outline" size="sm" onClick={refresh}>{t('retry')}</Button></div>}
      {actionError !== null && <p style={errorStyle} role="alert">{actionError}</p>}
      {projects !== null && projects.length === 0 && <div style={emptyStyle} role="status">
        <strong>{t('noProjects')}</strong><span style={metaStyle}>{t('noProjectsHint')}</span>
      </div>}

      {projects !== null && projects.length > 0 && <>
        <div style={panelStyle}>
          <div style={panelHeadStyle}>
            <span style={countStyle}>{snapshot === null ? t('loadingRecords') : t('total', { count: String(snapshot.total) })}</span>
            <div style={searchBoxStyle}>
              <Input type="search" value={searchText} icon={<IconSearchOutlineRegular size={14} />} style={searchInputStyle}
                aria-label={t('searchPlaceholder')} placeholder={t('searchPlaceholder')}
                onChange={event => { setSearchText(event.target.value) }}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submitSearch() } }} />
            </div>
            <Button variant="outline" size="sm" disabled={loading || busy} onClick={submitSearch}>{t('search')}</Button>
            {searchText !== '' && <Button variant="ghost" size="sm" onClick={() => { setSearchText(''); setQuery(''); setPage(1); setExpandedId(null) }}>{t('clearSearch')}</Button>}
          </div>
          <div style={toolbarStyle}>
            <Menu open={openMenu === 'project'} onClose={() => { setOpenMenu(null) }} portal autoFocus align="start"
              selectedId={projectKey} items={projectItems}
              onSelect={id => { setProjectKey(id); setQuery(''); setSearchText(''); setPage(1); setExpandedId(null); setOpenMenu(null); setActionError(null) }}
              anchor={<Button variant="outline" size="sm" aria-label={t('project')} aria-haspopup="menu" aria-expanded={openMenu === 'project'} onClick={() => { setOpenMenu(openMenu === 'project' ? null : 'project') }}>
                <span>{t('project')}：{projectLabel}</span><IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </Button>} />
            <Menu open={openMenu === 'kind'} onClose={() => { setOpenMenu(null) }} portal autoFocus align="start"
              selectedIds={kinds} items={kindItems}
              onSelect={id => { setKinds(previous => toggleMemoryKindFilter(previous, id as MemoryKindDto)); setPage(1); setExpandedId(null); setActionError(null) }}
              anchor={<Button variant="outline" size="sm" aria-label={t('fieldKind')} aria-haspopup="menu" aria-expanded={openMenu === 'kind'} onClick={() => { setOpenMenu(openMenu === 'kind' ? null : 'kind') }}>
                <span>{kindLabel}</span><IconChevronDownOutlineRegular size={12} aria-hidden="true" />
              </Button>} />
            <SegmentedControl id={searchModeId} label={t('searchMode')} value={searchMode} disabled={loading || busy || !searchModeAvailable}
              options={searchModeOptions}
              onChange={value => {
                setSearchMode(value as MemorySearchMode)
                setPage(1)
                setExpandedId(null)
                setActionError(null)
                const nextQuery = searchText.trim()
                if (nextQuery !== '' && nextQuery !== query) setQuery(nextQuery)
              }} />
            <span style={spacerStyle} />
            <Button variant="ghost" size="sm" disabled={loading || busy} onClick={refresh}>{t('refresh')}</Button>
            <Button variant="ghost" size="sm" disabled={loading || busy} onClick={() => { void runMutation({ action: 'reindex' }) }}>{t('reindex')}</Button>
            <Button variant="ghost" size="sm" disabled={loading || busy || snapshot === null || snapshot.total === 0} onClick={() => setConfirmClear(true)}>{t('clearAll')}</Button>
          </div>
          {query !== '' && <p style={metaStyle} role="note">{searchModeHint(t, searchMode)}</p>}
          {loadError !== null && <p style={errorStyle} role="alert">{t('loadFailed', { message: loadError })}</p>}
        {loading && snapshot === null && <p style={metaStyle} role="status">{t('loadingRecords')}</p>}
        {snapshot !== null && snapshot.total === 0 && !loading && <div style={emptyStyle} role="status">
          <strong>{t('noRecords')}</strong><span style={metaStyle}>{t('noRecordsHint')}</span>
        </div>}

        {snapshot !== null && snapshot.records.length > 0 && <div style={listStyle} aria-busy={loading}>
            {groups.map(group => <section key={group.kind} style={groupStyle}>
              <div style={groupHeadStyle}>
                <span style={groupLabelStyle}>{t(KIND_LABEL_KEYS[group.kind])}</span>
                <span style={groupCountStyle}>{String(group.records.length)}</span>
              </div>
              {group.records.map(record => {
                const expanded = expandedId === record.id
                const summary = getMemoryRecordSummary(record, expanded)
                const contentId = `memory-record-content-${record.id}`
                return <article key={record.id} style={recordStyle} data-memory-id={record.id}>
                  <div style={recordHeadStyle}>
                    <button type="button" style={recordTitleStyle} aria-expanded={expanded} aria-controls={expanded ? contentId : undefined} title={expanded ? t('collapse') : t('expand')} onClick={() => { setExpandedId(expanded ? null : record.id) }}>
                      <span style={{ ...recordChevronStyle, transform: expanded ? 'rotate(90deg)' : undefined }}><IconChevronRightOutlineRegular size={12} aria-hidden="true" /></span>
                      <span style={recordTitleTextStyle}>{record.title || t('untitled')}</span>
                    </button>
                    {record.status !== 'active' && <Tag tone="neutral">{t(STATUS_LABEL_KEYS[record.status])}</Tag>}
                    <Tag tone="neutral">{t(KIND_LABEL_KEYS[record.kind])}</Tag>
                  </div>
                  {summary !== '' && <p style={recordSummaryStyle}>{summary}</p>}
                  {expanded && <div id={contentId} style={recordContentStyle}>{record.content}</div>}
                  {expanded && record.reason && <p style={recordSummaryStyle}>{t('reason')}: {record.reason}</p>}
                  {expanded && <span style={recordTimeStyle}>{t('revision', { revision: String(record.revision) })} · {t('sourceSession')}: {record.sourceSessionId ?? '—'}</span>}
                  <div style={recordFooterStyle}>
                    {record.tags.some(tag => tag !== WORK_HISTORY_TAG || record.kind !== 'work-history') && <div style={tagListStyle}>{record.tags.filter(tag => tag !== WORK_HISTORY_TAG || record.kind !== 'work-history').map(tag => <Tag key={tag} tone="neutral">{tag === WORK_HISTORY_TAG ? t('workHistoryTag') : tag}</Tag>)}</div>}
                    <span style={spacerStyle} />
                    <span style={recordTimeStyle}>{t('updatedAt', { time: formatTime(record.updatedAt) })}</span>
                    <div style={recordActionsStyle}>
                      <Tooltip label={t('edit')} side="top" delayMs={300}>
                        <Button variant="ghost" size="sm" style={recordIconButtonStyle} icon={<IconEditOutlineRegular size={15} aria-hidden="true" />} disabled={busy} aria-label={t('edit')} onClick={() => openEdit(record)} />
                      </Tooltip>
                      <Tooltip label={t('delete')} side="top" delayMs={300}>
                        <Button variant="ghost" size="sm" style={recordIconButtonStyle} icon={<IconTrashOutlineRegular size={15} aria-hidden="true" />} disabled={busy} aria-label={t('delete')} onClick={() => setConfirmDelete(record)} />
                      </Tooltip>
                    </div>
                  </div>
                </article>
              })}
            </section>)}
          </div>}
          {snapshot !== null && snapshot.total > 0 && <div style={paginationStyle}>
            <span style={metaStyle}>{t('pageSummary', { page: String(page), pageCount: String(pageCount) })} · {t('pageSizeLabel', { size: String(MEMORY_MANAGEMENT_PAGE_SIZE) })}</span>
            <div style={pageButtonsStyle}>
              <Button variant="ghost" size="sm" disabled={loading || busy || page <= 1} onClick={() => setPage(page - 1)}>{t('pagePrev')}</Button>
              <Button variant="ghost" size="sm" disabled={loading || busy || page >= pageCount} onClick={() => setPage(page + 1)}>{t('pageNext')}</Button>
            </div>
          </div>}
        </div>
      </>}

      {projects !== null && <MemoryTransferPanel t={t} projects={projects} onSuccess={onSuccess} onChanged={refresh} pickDirectory={pickDirectory} />}

      <Modal open={editing !== null} onClose={() => { if (!busy) setEditing(null) }} title={t('editTitle')} closeLabel={t('close')}
        footer={<>
          <Button variant="outline" size="md" disabled={busy} onClick={() => setEditing(null)}>{t('cancel')}</Button>
          <Button variant="primary" size="md" disabled={busy} onClick={() => { void saveEdit() }}>{busy ? t('saving') : t('save')}</Button>
        </>}>
        {editing !== null && <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={fieldStyle}><label style={fieldLabelStyle}>{t('fieldKind')}</label><select value={editing.kind} onChange={event => setEditing({ ...editing, kind: event.target.value as MemoryKindDto })}>
            {MEMORY_KIND_VALUES.filter(value => value !== 'work-history' || editing.kind === 'work-history').map(value => <option key={value} value={value}>{t(KIND_LABEL_KEYS[value])}</option>)}
          </select></div>
          <div style={fieldStyle}><label style={fieldLabelStyle}>{t('fieldTitle')}</label><Input value={editing.title} onChange={event => setEditing({ ...editing, title: event.target.value })} /></div>
          <div style={fieldStyle}><label style={fieldLabelStyle}>{t('fieldSummary')}</label><Input value={editing.summary} onChange={event => setEditing({ ...editing, summary: event.target.value })} /></div>
          <div style={fieldStyle}><label style={fieldLabelStyle}>{t('fieldContent')}</label><textarea style={textAreaStyle} value={editing.content} onChange={event => setEditing({ ...editing, content: event.target.value })} /></div>
          <div style={fieldStyle}><label style={fieldLabelStyle}>{t('fieldTags')}</label><Input value={editing.tags} onChange={event => setEditing({ ...editing, tags: event.target.value })} /></div>
          {editError !== null && <p style={errorStyle} role="alert">{editError}</p>}
        </div>}
      </Modal>

      <Modal open={confirmDelete !== null} onClose={() => { if (!busy) setConfirmDelete(null) }} title={t('deleteTitle')}
        description={confirmDelete === null ? undefined : t('deleteDescription', { name: confirmDelete.title || t('untitled') })} tone="warning" closeLabel={t('close')}
        footer={<>
          <Button variant="outline" size="md" disabled={busy} onClick={() => setConfirmDelete(null)}>{t('cancel')}</Button>
          <Button variant="primary" size="md" disabled={busy} onClick={() => { void doDelete() }}>{t('deleteConfirm')}</Button>
        </>} />

      <Modal open={confirmClear} onClose={() => { if (!busy) setConfirmClear(false) }} title={t('clearTitle')}
        description={t('clearDescription', { count: String(snapshot?.total ?? 0) })} tone="warning" closeLabel={t('close')}
        footer={<>
          <Button variant="outline" size="md" disabled={busy} onClick={() => setConfirmClear(false)}>{t('cancel')}</Button>
          <Button variant="primary" size="md" disabled={busy} onClick={() => { void doClear() }}>{t('clearConfirm')}</Button>
        </>} />
    </div>
  )
}
