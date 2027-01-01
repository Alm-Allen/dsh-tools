import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  Button, IconArchiveOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconCloseOutlineRegular,
  IconFolderCloseRegular, IconFolderOpenRegular,
  IconSearchOutlineRegular, IconTrashOutlineRegular, IconUnarchiveOutlineRegular, Modal, RiskConfirmation, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ISessions, SessionListState, SessionSearchItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import { checklistCss } from '../checklist-styles.ts'
import { filterArchivedGroups, useArchiveSearch } from './search.ts'
import type { ArchivedSessionsLocaleKey } from './locales.ts'
import {
  deleteArchivedSessions, groupArchivedSessions, restoreArchivedSessions, sameArchivedSessionList,
  type ArchivedMutationAttempt, type ArchivedMutationOutcome,
} from './model.ts'

type SnapshotSelectorHook<Snapshot> = <Result>(selector: (snapshot: Snapshot) => Result) => Result
type Translate = (key: ArchivedSessionsLocaleKey, params?: Record<string, string>) => string

export interface ArchivedSessionsHeaderActionProps {
  readonly busy: boolean
  readonly t: Translate
  readonly searchSessions: ISessions['searchStream']
  readonly getWorkspace: () => WorkspaceSnapshot
  readonly canUnarchive: (sessionId: SessionId) => boolean
  readonly canDelete: (sessionId: SessionId) => boolean
  readonly unarchiveSession: (sessionId: SessionId) => Promise<void>
  readonly deleteSession: (sessionId: SessionId) => Promise<readonly SessionId[]>
  readonly useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
  readonly useSessions: SnapshotSelectorHook<SessionListState>
}

interface DeleteConfirmation {
  readonly sessionIds: readonly SessionId[]
  readonly expectedArchivedIds: readonly SessionId[]
}

interface Notice {
  readonly tone: 'error' | 'success'
  readonly text: string
}

const archivedTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

const noticeStyle: CSSProperties = { borderRadius: 'var(--dsw-radius-md)', fontSize: 13, lineHeight: '20px', margin: '8px 0', padding: '8px 12px' }
const statusStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, lineHeight: '20px', margin: '8px 0' }

const ARCHIVED_DIALOG_CSS = `
.dsh-tools-archived-dialog[role="dialog"] { width: min(680px, 100%); max-height: 100%; }
.dsh-tools-archived-content { min-height: 0; overflow-y: auto; }
.dsh-tools-archived-dialog .dsh-seed-mcl-surface { max-height: min(58dvh, 480px); }
.dsh-tools-archived-dialog .dsh-seed-mcl-groups { flex: 1; overscroll-behavior: contain; }
.dsh-tools-archived-dialog .dsh-seed-mcl-group-label {
  flex: 1 1 110px; min-width: 0; max-width: 100%; min-height: 24px; padding: 0;
  background: transparent; border: 0; border-radius: var(--dsw-radius-xs); cursor: pointer;
}
.dsh-tools-archived-dialog .dsh-seed-mcl-group-label:hover { color: var(--dsw-alias-label-primary); }
.dsh-tools-archived-dialog .dsh-seed-mcl-group-label:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); }
.dsh-tools-archived-dialog .dsh-seed-mcl-group-label[aria-expanded=true] > svg:first-child { transform: rotate(90deg); }
.dsh-tools-archived-dialog .dsh-seed-mcl-option { padding-inline-start: 23px; }
.dsh-tools-archived-dialog .dsh-seed-mcl-group-label > svg { flex: none; }
.dsh-tools-archived-dialog .dsh-seed-mcl-group-count { flex: none; }
.dsh-tools-archived-dialog .dsh-seed-mcl-hint, .dsh-tools-archived-group-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-tools-archived-dialog .dsh-seed-mcl-option > svg { color: var(--dsw-alias-label-tertiary); }
.dsh-tools-archived-dialog .dsh-seed-mcl-option[aria-checked=true] > svg { color: var(--dsw-alias-state-business-primary); }
.dsh-tools-archived-dialog mark { color: inherit; background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent); }
.dsh-tools-archived-status { min-width: 0; margin-right: auto; padding: 6px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dsh-tools-archived-actions { gap: 8px; }
.dsh-tools-archived-actions > span:not(.dsh-tools-archived-status) { display: inline-flex; }
.dsh-tools-archived-actions button[aria-label] { width: 36px; padding: 0; gap: 0; }
.dsh-tools-archived-actions button:disabled { pointer-events: none; }
.dsh-tools-archived-actions .delete-selected {
  --dsw-alias-button-primary-fill: var(--dsw-alias-state-error-primary);
  --dsw-alias-button-primary-hover: color-mix(in srgb, var(--dsw-alias-state-error-primary) 90%, var(--dsw-alias-label-primary));
}
@media (max-width: 480px) { .dsh-tools-archived-dialog { padding-bottom: 16px; } }
`

function failureText(attempt: ArchivedMutationAttempt, t: Translate): string {
  if (attempt.permissionDenied === true) return t('permissionDenied')
  return attempt.error ?? t('unknownError')
}

function outcomeNotice(outcome: ArchivedMutationOutcome, action: 'restore' | 'delete', t: Translate): Notice {
  if (outcome.failed === 0) {
    return { tone: 'success', text: t(action === 'restore' ? 'restoreSuccess' : 'deleteSuccess', { count: String(outcome.succeeded) }) }
  }
  const details = outcome.attempts.filter(attempt => !attempt.ok).slice(0, 5)
    .map(attempt => `${attempt.sessionId}: ${failureText(attempt, t)}`).join('；')
  if (outcome.succeeded === 0) return { tone: 'error', text: t('mutationFailed', { message: details }) }
  return { tone: 'error', text: t('mutationPartial', { succeeded: String(outcome.succeeded), failed: String(outcome.failed), details }) }
}

/** 侧栏标题区的已归档会话入口：所有数据来自原生工作区与会话快照。 */
export function ArchivedSessionsHeaderAction(props: ArchivedSessionsHeaderActionProps): React.JSX.Element {
  const { busy, t, useWorkspaces } = props
  const count = useWorkspaces(state => state.archivedSessionIds.length)
  const [open, setOpen] = useState(false)
  return (
    <>
      <Tooltip label={count === 0 ? t('actionLabel') : t('actionLabelCount', { count: String(count) })} side="bottom" delayMs={500} portal>
        <Button aria-label={t('actionLabel')} disabled={busy} onClick={() => setOpen(true)}>
          <IconArchiveOutlineRegular size={16} />
        </Button>
      </Tooltip>
      {open && <ArchivedSessionsDialog {...props} onClose={() => setOpen(false)} />}
    </>
  )
}

function ArchiveAction({ label, disabled, onClick, className, children }: {
  label: string
  disabled: boolean
  onClick: () => void
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  // 让禁用按钮也能通过外层锚点显示操作提示。
  return (
    <Tooltip label={label} side="top" delayMs={300} portal>
      <span>
        <Button variant="primary" className={className} aria-label={label} disabled={disabled} onClick={onClick}>
          {children}
        </Button>
      </span>
    </Tooltip>
  )
}

function SessionBubbleIcon(): React.JSX.Element {
  return (
    <svg width="17" height="17" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.4 11.25A6.5 6.5 0 1 1 5.65 14.05C4.3 13.53 3.9 12.77 2.05 14.3"
        vectorEffect="non-scaling-stroke" stroke="currentColor" strokeLinecap="round" />
      <g fill="currentColor">
        <circle cx="5.3" cy="8" r="0.8" />
        <circle cx="8" cy="8" r="0.8" />
        <circle cx="10.7" cy="8" r="0.8" />
      </g>
    </svg>
  )
}

function excerpt(hit: SessionSearchItem): React.ReactNode {
  const parts: React.ReactNode[] = []
  let offset = 0
  for (const { start, end } of hit.highlights) {
    parts.push(hit.snippet.slice(offset, start), <mark key={start}>{hit.snippet.slice(start, end)}</mark>)
    offset = end
  }
  return [...parts, hit.snippet.slice(offset)]
}

function ArchivedSessionsDialog({
  t, getWorkspace, searchSessions, canUnarchive, canDelete, unarchiveSession, deleteSession,
  useWorkspaces, useSessions, onClose,
}: ArchivedSessionsHeaderActionProps & { onClose: () => void }): React.JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [busyAction, setBusyAction] = useState<'restore' | 'delete' | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [confirmation, setConfirmation] = useState<DeleteConfirmation | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const archivedIds = useWorkspaces(state => state.archivedSessionIds)
  const workspaceList = useWorkspaces(state => state.items)
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceState = useWorkspaces(state => state.state)
  const workspaceError = useWorkspaces(state => state.error)
  const sessionDelete = useWorkspaces(state => state.capabilities.sessionDelete)
  const sessionsById = useSessions(state => state.byId)
  const groups = useMemo(() => groupArchivedSessions(archivedIds, workspaceList, sessionsById), [archivedIds, workspaceList, sessionsById])
  // 按未筛选的清单估算高度，避免输入时弹窗随搜索结果跳动。
  const cardHeight = 104 + groups.length * 30 + archivedIds.length * 44
  const deleting = useWorkspaces(state => state.deletingSessionIds)
  const [query, setQuery] = useState('')
  const keyword = query.trim()
  // 搜索结果单独折叠，清空搜索后还原项目列表的展开状态。
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [collapsedMatches, setCollapsedMatches] = useState<ReadonlySet<string>>(new Set())
  const folded = keyword ? collapsedMatches : collapsed
  const toggleGroup = (key: string): void => {
    const update = keyword ? setCollapsedMatches : setCollapsed
    update(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const search = useArchiveSearch(searchSessions, keyword, archivedIds)
  const unassigned = t('noWorkspace')
  const visibleGroups = useMemo(() => filterArchivedGroups(groups, keyword, search.hits, unassigned),
    [groups, keyword, search.hits, unassigned])
  const visible = new Set(visibleGroups.flatMap(group => group.rows.map(row => row.sessionId)))
  const visibleIds = archivedIds.filter(id => visible.has(id))
  const pending = new Set(deleting)
  const restorable = new Set(visibleIds.filter(id => !pending.has(id) && canUnarchive(id)))
  const deletable = new Set(visibleIds.filter(id => !pending.has(id) && sessionDelete && canDelete(id)))
  const selectableIds = visibleIds.filter(id => restorable.has(id) || deletable.has(id))
  const selectable = new Set<string>(selectableIds)
  const selectedIds = selectableIds.filter(id => selected.has(id))
  const restoreIds = selectedIds.filter(id => restorable.has(id))
  const deleteIds = selectedIds.filter(id => deletable.has(id))
  const loading = workspacePhase !== 'ready' && workspaceState !== 'error'
  const stale = confirmation !== null && !sameArchivedSessionList(confirmation.expectedArchivedIds, archivedIds)
  const working = busyAction !== null

  useEffect(() => {
    if (stale) setAcknowledged(false)
  }, [stale])

  // 每次原生调用前重读快照，跳过已被其他窗口恢复或正在删除的会话。
  const stillArchived = (id: SessionId, deleting: boolean): boolean => {
    const snapshot = getWorkspace()
    return snapshot.phase === 'ready' && snapshot.state !== 'error'
      && snapshot.archivedSessionIds.includes(id) && !snapshot.deletingSessionIds.includes(id)
      && (!deleting || snapshot.capabilities.sessionDelete)
  }

  const closeManager = (): void => {
    if (!working) onClose()
  }

  const changeQuery = (value: string): void => {
    const next = value.replaceAll('\0', '')
    if (next.trim() !== keyword) {
      setSelected(new Set())
      setCollapsedMatches(new Set())
    }
    setQuery(next)
  }

  const toggleRows = (ids: readonly string[], checked: boolean): void => {
    setSelected(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  const selectionActions = (ids: readonly string[], count: number, group = false) => (
    <span className={group ? 'dsh-seed-mcl-group-actions' : 'dsh-seed-mcl-head-actions'}>
      <button type="button" className="dsh-seed-mcl-action" disabled={working || count === ids.length} onClick={() => toggleRows(ids, true)}>
        {t(group ? 'selectGroup' : 'selectAll')}
      </button>
      <button type="button" className="dsh-seed-mcl-action" disabled={working || count === 0} onClick={() => toggleRows(ids, false)}>
        {t(group ? 'clearGroup' : 'clearAll')}
      </button>
    </span>
  )

  const handleRestore = async (): Promise<void> => {
    const targets = [...restoreIds]
    if (working || targets.length === 0) return
    setBusyAction('restore')
    setNotice(null)
    const outcome = await restoreArchivedSessions(targets, {
      canUnarchive: id => stillArchived(id, false) && canUnarchive(id), unarchiveSession,
    })
    const succeeded = new Set(outcome.attempts.filter(attempt => attempt.ok).map(attempt => attempt.sessionId))
    setSelected(previous => new Set([...previous].filter(sessionId => !succeeded.has(sessionId))))
    setNotice(outcomeNotice(outcome, 'restore', t))
    setBusyAction(null)
  }

  const reviewLatest = (): void => {
    setConfirmation(null)
    setAcknowledged(false)
  }

  const openDeleteSelected = (): void => {
    if (working || deleteIds.length === 0) return
    setAcknowledged(false)
    setConfirmation({ sessionIds: [...deleteIds], expectedArchivedIds: [...archivedIds] })
  }

  const confirmDeletion = (): void => {
    const current = confirmation
    if (current === null || working || !acknowledged || stale) return
    if (!sameArchivedSessionList(current.expectedArchivedIds, getWorkspace().archivedSessionIds)) {
      setAcknowledged(false)
      return
    }
    setConfirmation(null)
    setAcknowledged(false)
    setBusyAction('delete')
    setNotice(null)
    void deleteArchivedSessions(current.sessionIds, {
      canDelete: id => stillArchived(id, true) && canDelete(id), deleteSession,
    }).then(outcome => {
      const succeeded = new Set(outcome.attempts.filter(attempt => attempt.ok).map(attempt => attempt.sessionId))
      setSelected(previous => new Set([...previous].filter(sessionId => !succeeded.has(sessionId))))
      setNotice(outcomeNotice(outcome, 'delete', t))
      setBusyAction(null)
    })
  }

  const noticeBackground = notice?.tone === 'error'
    ? { background: 'var(--dsw-alias-state-error-tertiary, var(--dsw-alias-bg-module-platform))', color: 'var(--dsw-alias-state-error-primary)' }
    : { background: 'var(--dsw-alias-state-success-tertiary, var(--dsw-alias-bg-module-platform))', color: 'var(--dsw-alias-state-success-primary)' }
  const deleteCount = String(confirmation?.sessionIds.length ?? 0)

  return (
    <>
      <Modal
        open
        onClose={closeManager}
        closeLabel={t('close')}
        title={t('title')}
        className="dsh-tools-archived-dialog"
        contentClassName="dsh-tools-archived-content"
      >
        <style>{checklistCss + ARCHIVED_DIALOG_CSS}</style>
        {working && <p style={statusStyle} role="status">{t('working')}</p>}
        {notice !== null && <p style={{ ...noticeStyle, ...noticeBackground }} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
        {loading && <p style={statusStyle} role="status">{t('loading')}</p>}
        {workspaceState === 'error' && <p style={{ ...noticeStyle, ...noticeBackground }} role="alert">{t('loadFailed', { message: workspaceError?.message ?? '' })}</p>}
        {!loading && workspaceState !== 'error' && archivedIds.length === 0 && <p style={statusStyle} role="status">{t('empty')}</p>}
        {!loading && workspaceState !== 'error' && archivedIds.length > 0 && (
          <div className="dsh-seed-mcl">
            <div className="dsh-seed-mcl-surface" style={{ height: cardHeight }}>
              <div className="dsh-seed-mcl-head">
                <span className="dsh-seed-mcl-count" aria-live="polite">{selectedIds.length}/{visibleIds.length}</span>
                <div className="dsh-seed-mcl-searchbox">
                  <span className="dsh-seed-mcl-search-icon"><IconSearchOutlineRegular size={14} /></span>
                  <input type="search" className="dsh-seed-mcl-search" value={query} maxLength={500} disabled={working}
                    placeholder={t('search')} aria-label={t('search')} onChange={event => changeQuery(event.target.value)} />
                  {query !== '' && (
                    <button type="button" className="dsh-seed-mcl-search-clear" aria-label={t('clearSearch')} disabled={working} onClick={() => changeQuery('')}>
                      <IconCloseOutlineRegular size={12} />
                    </button>
                  )}
                </div>
                {selectionActions(selectableIds, selectedIds.length)}
              </div>
              <div className="dsh-seed-mcl-groups" aria-busy={working || search.status === 'searching'}>
                <div className="dsh-seed-mcl-list" role="group" aria-label={t('title')}>
                  {visibleGroups.map(group => {
                    const title = group.title ?? unassigned
                    const expanded = !folded.has(group.key)
                    const ids = group.rows.map(row => row.sessionId).filter(id => selectable.has(id))
                    const count = ids.filter(id => selected.has(id)).length
                    return (
                      <section key={group.key} className="dsh-seed-mcl-group" aria-label={title} data-archived-sessions-group>
                        <div className="dsh-seed-mcl-group-head">
                          <button type="button" className="dsh-seed-mcl-group-label" aria-expanded={expanded}
                            title={t(expanded ? 'collapseGroup' : 'expandGroup', { name: title })} onClick={() => toggleGroup(group.key)}>
                            <IconChevronRightOutlineRegular size={12} />
                            {expanded ? <IconFolderOpenRegular size={14} /> : <IconFolderCloseRegular size={14} />}
                            <span className="dsh-tools-archived-group-name" title={title}>{title}</span>
                            <span className="dsh-seed-mcl-group-count" data-has-enabled={count > 0}>{count}/{group.rows.length}</span>
                          </button>
                          {selectionActions(ids, count, true)}
                        </div>
                        {expanded && group.rows.map(row => {
                          const hit = search.hits.get(row.sessionId)
                          const name = row.name === row.sessionId && hit?.title ? hit.title : row.name
                          const checked = selected.has(row.sessionId) && selectable.has(row.sessionId)
                          return (
                            <button key={row.sessionId} type="button" role="checkbox" aria-checked={checked} title={name}
                              className="dsh-seed-mcl-option" data-session-id={row.sessionId} disabled={working || !selectable.has(row.sessionId)}
                              onClick={() => toggleRows([row.sessionId], !checked)}>
                              <SessionBubbleIcon />
                              <span className="dsh-seed-mcl-copy">
                                <span className="dsh-seed-mcl-name">{name}</span>
                                {hit && hit.field !== 'title' && hit.snippet
                                  ? <span className="dsh-seed-mcl-hint">{t(hit.field)} · {excerpt(hit)}</span>
                                  : row.updatedAt !== null && <span className="dsh-seed-mcl-hint">{t('updatedAt', { time: archivedTimeFormat.format(row.updatedAt) })}</span>}
                              </span>
                              <span className="dsh-seed-mcl-check">{checked && <IconCheckOutlineRegular size={14} />}</span>
                            </button>
                          )
                        })}
                      </section>
                    )
                  })}
                </div>
                {visibleGroups.length === 0 && search.status === 'ready' && <p className="dsh-seed-mcl-empty" role="status">{t('noMatches')}</p>}
                {search.more && <button type="button" className="dsh-seed-mcl-action" disabled={working} onClick={search.loadMore}>{t('more')}</button>}
              </div>
              <div className="dsh-seed-mcl-footer dsh-tools-archived-actions">
                {search.status !== 'ready' && (
                  <span className="dsh-tools-archived-status" role="status">
                    {t(search.status)}
                    {(search.status === 'failed' || search.status === 'incomplete') && (
                      <button type="button" className="dsh-seed-mcl-action" disabled={working} onClick={search.retry}>{t('retry')}</button>
                    )}
                  </span>
                )}
                {!sessionDelete && <span className="dsh-tools-archived-status">{t('deleteUnavailable')}</span>}
                <ArchiveAction
                  label={t('batchRestore', { count: String(restoreIds.length) })}
                  disabled={working || restoreIds.length === 0}
                  onClick={() => { void handleRestore() }}
                >
                  <IconUnarchiveOutlineRegular size={18} />
                </ArchiveAction>
                <ArchiveAction
                  className="delete-selected"
                  label={t('batchDelete', { count: String(deleteIds.length) })}
                  disabled={working || deleteIds.length === 0}
                  onClick={openDeleteSelected}
                >
                  <IconTrashOutlineRegular size={18} />
                </ArchiveAction>
              </div>
            </div>
          </div>
        )}
      </Modal>
      <RiskConfirmation
        open={confirmation !== null}
        title={t('deleteSelectedTitle')}
        description={t('deleteSelectedDesc', { count: deleteCount })}
        acknowledgeLabel={t('deleteAcknowledge')}
        cancelLabel={t('close')}
        closeLabel={t('close')}
        confirmLabel={t('deleteConfirmCount', { count: deleteCount })}
        acknowledged={acknowledged}
        disabled={working || stale}
        onAcknowledgedChange={setAcknowledged}
        onCancel={() => { if (!working) { setConfirmation(null); setAcknowledged(false) } }}
        onConfirm={confirmDeletion}
      >
        {stale && (
          <>
            <p role="alert">{t('archiveChanged')}</p>
            <Button variant="outline" size="sm" onClick={reviewLatest}>{t('reviewLatest')}</Button>
          </>
        )}
      </RiskConfirmation>
    </>
  )
}
