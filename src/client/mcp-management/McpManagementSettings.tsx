import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { McpLocaleKey } from './locales.ts'
import {
  buildMcpServerRows, describeMcpStatus, draftFromMcpRow, emptyMcpServerDraft,
  type McpCustomServersList, type McpManagedServerView, type McpPluginEntry,
  type McpServerDraft, type McpServerRow,
} from './model.ts'
import { MCP_MANAGEMENT_CSS } from './styles.ts'

type Translate = (key: McpLocaleKey, params?: Record<string, string>) => string

export interface McpRemoteAnswer<T = unknown> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly message?: string }
}

export interface McpProbeResult {
  readonly ok: boolean
  readonly toolNames?: readonly string[]
  readonly truncated?: boolean
  readonly message?: string
}

export interface McpRemoteStream<T> extends AsyncIterable<{ readonly value: T; accept(): void }> {
  dispose(): Promise<void>
}

export interface McpManagementRemote {
  readonly mcpManager?: {
    watch(signal: AbortSignal): AsyncIterable<readonly McpManagedServerView[]>
    probe(name: string, signal: AbortSignal): Promise<McpRemoteAnswer<McpProbeResult>>
    restart(name: string): Promise<McpRemoteAnswer<unknown>>
  }
  readonly connectors?: {
    watchServers(signal: AbortSignal): AsyncIterable<McpCustomServersList>
    saveServer(draft: McpServerDraft, revision: string, id?: string): Promise<McpRemoteAnswer<unknown>>
    removeServer(id: string, revision: string): Promise<McpRemoteAnswer<unknown>>
    setServerEnabled(id: string, enabled: boolean, revision: string): Promise<McpRemoteAnswer<unknown>>
  }
  readonly pluginManager?: {
    listPlugins(options: Record<string, never>): Promise<McpRemoteAnswer<readonly McpPluginEntry[]>>
  }
  readonly $stream?: <T>(options: {
    readonly name: string
    readonly open: (signal: AbortSignal) => AsyncIterable<T>
    readonly ended: () => Error
  }) => McpRemoteStream<T>
}

export interface McpManagementInitialState {
  readonly managed: readonly McpManagedServerView[]
  readonly custom: McpCustomServersList | null
}

export interface McpManagementProps {
  readonly t: Translate
  readonly remote?: McpManagementRemote
  /** 仅用于静态渲染验证 */
  readonly initialState?: McpManagementInitialState
}

interface DraftFormState {
  readonly id: string | undefined
  readonly draft: McpServerDraft
}

interface Notice {
  readonly kind: 'ok' | 'error'
  readonly text: string
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function McpManagementSettings({ t, remote, initialState }: McpManagementProps): React.JSX.Element {
  const [managed, setManaged] = useState<readonly McpManagedServerView[]>(initialState?.managed ?? [])
  const [customList, setCustomList] = useState<McpCustomServersList | null>(initialState?.custom ?? null)
  const [pluginEntries, setPluginEntries] = useState<readonly McpPluginEntry[]>([])
  const [loading, setLoading] = useState(initialState === undefined)
  const [loadFailure, setLoadFailure] = useState<string | null>(null)
  const [customLoadFailure, setCustomLoadFailure] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [draftForm, setDraftForm] = useState<DraftFormState | null>(null)
  const [deleteKey, setDeleteKey] = useState<string | null>(null)
  const rows = useMemo(() => buildMcpServerRows(customList, managed, pluginEntries), [customList, managed, pluginEntries])

  useEffect(() => {
    const manager = remote?.mcpManager
    const streamFactory = remote?.$stream
    if (manager === undefined || streamFactory === undefined) {
      setLoading(false)
      if (initialState === undefined) setLoadFailure('MCP 管理服务不可用')
      return
    }
    let active = true
    let stream: McpRemoteStream<readonly McpManagedServerView[]> | undefined
    setLoading(true)
    setLoadFailure(null)
    try {
      stream = streamFactory<readonly McpManagedServerView[]>({
        name: 'MCP server state',
        open: signal => manager.watch(signal),
        ended: () => new Error('MCP server state stream ended'),
      })
    } catch (error) {
      setLoading(false)
      setLoadFailure(errorText(error))
      return
    }
    void (async () => {
      try {
        for await (const item of stream) {
          if (!active) break
          setManaged(item.value)
          item.accept()
          setLoading(false)
        }
      } catch (error) {
        if (active) { setLoadFailure(errorText(error)); setLoading(false) }
      }
    })()
    return () => { active = false; void stream?.dispose() }
  }, [remote, reloadToken])

  useEffect(() => {
    const connectors = remote?.connectors
    const streamFactory = remote?.$stream
    if (connectors === undefined || streamFactory === undefined) { setCustomList(null); setCustomLoadFailure(null); return }
    setCustomLoadFailure(null)
    let active = true
    let stream: McpRemoteStream<McpCustomServersList> | undefined
    try {
      stream = streamFactory<McpCustomServersList>({
        name: 'MCP custom server list',
        open: signal => connectors.watchServers(signal),
        ended: () => new Error('MCP custom server list stream ended'),
      })
    } catch (error) { setCustomList(null); setCustomLoadFailure(errorText(error)); return }
    void (async () => {
      try {
        for await (const item of stream) {
          if (!active) break
          setCustomList(item.value)
          item.accept()
        }
      } catch (error) { if (active) { setCustomList(null); setCustomLoadFailure(errorText(error)) } }
    })()
    return () => { active = false; void stream?.dispose() }
  }, [remote, reloadToken])

  useEffect(() => {
    const pluginManager = remote?.pluginManager
    if (pluginManager === undefined) { setPluginEntries([]); return }
    let active = true
    void (async () => {
      try {
        const answer = await pluginManager.listPlugins({})
        if (active && answer.ok && answer.value !== undefined) setPluginEntries(answer.value)
      } catch { if (active) setPluginEntries([]) }
    })()
    return () => { active = false }
  }, [remote, reloadToken])

  const connectorsUsable = customList?.available === true && remote?.connectors !== undefined
  const connectedCount = rows.filter(row => row.status?.state === 'connected' || (row.status === undefined && row.customState === 'on')).length

  const changeDraft = (patch: Partial<McpServerDraft>): void => {
    setDraftForm(current => current === null ? null : { ...current, draft: { ...current.draft, ...patch } })
  }

  const testConnection = async (row: McpServerRow): Promise<void> => {
    const manager = remote?.mcpManager
    if (manager === undefined) return
    setNotice(null)
    setBusyKey('test:' + row.key)
    try {
      const answer = await manager.probe(row.name, new AbortController().signal)
      if (!answer.ok || answer.value === undefined) {
        setNotice({ kind: 'error', text: t('testFailed', { message: answer.error?.message ?? '—' }) })
        return
      }
      const result = answer.value
      if (!result.ok) { setNotice({ kind: 'error', text: t('testFailed', { message: result.message ?? '—' }) }); return }
      const text = t(result.truncated === true ? 'testPassedTruncated' : 'testPassed', { count: String(result.toolNames?.length ?? 0) })
      setNotice({ kind: 'ok', text })
    } catch (error) { setNotice({ kind: 'error', text: t('testFailed', { message: errorText(error) }) }) }
    finally { setBusyKey(null) }
  }

  const restartServer = async (row: McpServerRow): Promise<void> => {
    const manager = remote?.mcpManager
    if (manager === undefined) return
    setNotice(null)
    setBusyKey('restart:' + row.key)
    try {
      const answer = await manager.restart(row.name)
      if (!answer.ok) setNotice({ kind: 'error', text: t('restartFailed', { message: answer.error?.message ?? '—' }) })
      else setNotice({ kind: 'ok', text: t('restarted') })
    } catch (error) { setNotice({ kind: 'error', text: t('restartFailed', { message: errorText(error) }) }) }
    finally { setBusyKey(null) }
  }

  const toggleServer = async (row: McpServerRow, enabled: boolean): Promise<void> => {
    const connectors = remote?.connectors
    if (connectors === undefined || customList?.available !== true || row.id === undefined) return
    setNotice(null)
    setBusyKey('toggle:' + row.key)
    try {
      const answer = await connectors.setServerEnabled(row.id, enabled, customList.revision)
      if (!answer.ok) setNotice({ kind: 'error', text: t('setEnabledFailed', { message: answer.error?.message ?? '—' }) })
    } catch (error) { setNotice({ kind: 'error', text: t('setEnabledFailed', { message: errorText(error) }) }) }
    finally { setBusyKey(null) }
  }

  const removeServer = async (row: McpServerRow): Promise<void> => {
    const connectors = remote?.connectors
    if (connectors === undefined || customList?.available !== true || row.id === undefined) return
    setNotice(null)
    setBusyKey('delete:' + row.key)
    try {
      const answer = await connectors.removeServer(row.id, customList.revision)
      if (!answer.ok) setNotice({ kind: 'error', text: t('deleteFailed', { message: answer.error?.message ?? '—' }) })
      else setDeleteKey(null)
    } catch (error) { setNotice({ kind: 'error', text: t('deleteFailed', { message: errorText(error) }) }) }
    finally { setBusyKey(null) }
  }

  const submitDraft = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const connectors = remote?.connectors
    if (connectors === undefined || customList?.available !== true || draftForm === null) return
    setNotice(null)
    setBusyKey('save')
    try {
      const normalized: McpServerDraft = { ...draftForm.draft, name: draftForm.draft.name.trim() }
      const toSave: McpServerDraft = normalized.transport === 'streamable-http' && normalized.token !== ''
        ? { ...normalized, auth: 'token' } : normalized
      const answer = await connectors.saveServer(toSave, customList.revision, draftForm.id)
      if (!answer.ok) { setNotice({ kind: 'error', text: t('saveFailed', { message: answer.error?.message ?? '—' }) }); return }
      setDraftForm(null)
      setNotice({ kind: 'ok', text: t('saved') })
    } catch (error) { setNotice({ kind: 'error', text: t('saveFailed', { message: errorText(error) }) }) }
    finally { setBusyKey(null) }
  }

  const openEdit = (row: McpServerRow): void => {
    const draft = draftFromMcpRow(row)
    if (draft === undefined) return
    setNotice(null)
    setDraftForm({ id: row.id, draft })
  }

  const busy = busyKey !== null
  return (
    <div className="dsh-mcp-root" data-mcp-management>
      <style>{MCP_MANAGEMENT_CSS}</style>
      <div className="dsh-mcp-head">
        <div>
          <h2 className="dsh-mcp-title">{t('title')}</h2>
          <p className="dsh-mcp-intro">{t('intro')}</p>
        </div>
        <div className="dsh-mcp-toolbar">
          <button type="button" className="dsh-mcp-button" disabled={loading} onClick={() => setReloadToken(value => value + 1)}>{t('refresh')}</button>
          <button type="button" className="dsh-mcp-button primary" disabled={!connectorsUsable || busy} onClick={() => { setNotice(null); setDraftForm({ id: undefined, draft: emptyMcpServerDraft() }) }}>{t('add')}</button>
        </div>
      </div>
      {notice !== null && <p className={`dsh-mcp-notice ${notice.kind}`} role="status">{notice.text}</p>}
      {loadFailure !== null && <p className="dsh-mcp-notice error" role="alert">{t('loadFailed', { message: loadFailure })} <button type="button" className="dsh-mcp-button" onClick={() => setReloadToken(value => value + 1)}>{t('retry')}</button></p>}
      {customLoadFailure !== null && <p className="dsh-mcp-notice error" role="alert">{t('loadFailed', { message: customLoadFailure })} <button type="button" className="dsh-mcp-button" onClick={() => setReloadToken(value => value + 1)}>{t('retry')}</button></p>}
      {(remote?.connectors === undefined || customList?.available === false) && <p className="dsh-mcp-notice error">{t('noConnector')}</p>}
      {loading && rows.length === 0 && <div className="dsh-mcp-state" role="status">{t('loading')}</div>}
      {!loading && rows.length === 0 && <div className="dsh-mcp-state"><strong>{t('empty')}</strong><span>{t('emptyHint')}</span></div>}
      {draftForm !== null && (
        <form className="dsh-mcp-form" onSubmit={submitDraft}>
          <h3>{draftForm.id === undefined ? t('addTitle') : t('editTitle')}</h3>
          <div className="dsh-mcp-fields">
            <label className="dsh-mcp-field">
              <span>{t('name')}</span>
              <input value={draftForm.draft.name} disabled={draftForm.id !== undefined} required onChange={event => changeDraft({ name: event.target.value })} />
              <span className="dsh-mcp-hint">{t('nameHint')}</span>
            </label>
            <label className="dsh-mcp-field">
              <span>{t('transport')}</span>
              <select value={draftForm.draft.transport} onChange={event => changeDraft({ transport: event.target.value === 'stdio' ? 'stdio' : 'streamable-http' })}>
                <option value="streamable-http">{t('transportHttp')}</option>
                <option value="stdio">{t('transportStdio')}</option>
              </select>
            </label>
            {draftForm.draft.transport === 'streamable-http' ? <>
              <label className="dsh-mcp-field wide">
                <span>{t('url')}</span>
                <input value={draftForm.draft.url} required onChange={event => changeDraft({ url: event.target.value })} />
              </label>
              <label className="dsh-mcp-field wide">
                <span>{t('token')}</span>
                <input type="password" value={draftForm.draft.token} onChange={event => changeDraft({ token: event.target.value })} />
              </label>
            </> : <>
              <label className="dsh-mcp-field wide">
                <span>{t('command')}</span>
                <input value={draftForm.draft.command} required onChange={event => changeDraft({ command: event.target.value })} />
              </label>
              <label className="dsh-mcp-field wide">
                <span>{t('args')}</span>
                <textarea value={draftForm.draft.args.join('\n')} onChange={event => changeDraft({ args: event.target.value.split(/\r?\n/).map(item => item.trim()).filter(Boolean) })} />
              </label>
              <label className="dsh-mcp-field wide">
                <span>{t('cwd')}</span>
                <input value={draftForm.draft.cwd} onChange={event => changeDraft({ cwd: event.target.value })} />
              </label>
            </> }
          </div>
          <div className="dsh-mcp-form-actions">
            <button type="button" className="dsh-mcp-button" onClick={() => setDraftForm(null)}>{t('cancel')}</button>
            <button type="submit" className="dsh-mcp-button primary" disabled={busy}>{busyKey === 'save' ? t('saving') : t('save')}</button>
          </div>
        </form>
      )}
      {rows.length > 0 && <>
        <div className="dsh-mcp-summary">{t('count', { total: String(rows.length), connected: String(connectedCount) })}</div>
        <ul className="dsh-mcp-list" aria-label={t('details')}>
          {rows.map(row => {
            const view = describeMcpStatus(row)
            return (
              <li className="dsh-mcp-row" key={row.key}>
                <div className="dsh-mcp-row-main">
                  <div className="dsh-mcp-row-title">
                    <strong className="dsh-mcp-name">{row.name}</strong>
                    <span className="dsh-mcp-tag">{t(row.source === 'custom' ? 'sourceCustom' : row.source === 'standalone' ? 'sourceStandalone' : 'sourceManaged')}</span>
                    {row.inherited && <span className="dsh-mcp-tag">{t('inherited')}</span>}
                  </div>
                  {row.endpoint !== '' && <span className="dsh-mcp-meta">{row.transport} · {row.endpoint}</span>}
                  <span className={`dsh-mcp-status ${view.tone}`}><i className="dsh-mcp-dot" aria-hidden="true" />{t(view.key, view.params)}</span>
                </div>
                <div className="dsh-mcp-actions">
                  {row.source !== 'standalone' && <>
                  <button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => void testConnection(row)}>
                    {busyKey === 'test:' + row.key ? t('testing') : t('test')}
                  </button>
                  <button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => void restartServer(row)}>
                    {busyKey === 'restart:' + row.key ? t('restarting') : t('restart')}
                  </button>
                  </>}
                  {row.source === 'custom' && row.id !== undefined && customList?.available === true && <>
                    <button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => void toggleServer(row, row.customState !== 'on')}>
                      {row.customState === 'on' ? t('disable') : t('enable')}
                    </button>
                    {row.editable && <button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => openEdit(row)}>{t('edit')}</button>}
                    {!row.inherited && (deleteKey === row.key ? <span className="dsh-mcp-confirm"><span>{t('deleteConfirm', { name: row.name })}</span><button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => void removeServer(row)}>{t('delete')}</button><button type="button" className="dsh-mcp-button" onClick={() => setDeleteKey(null)}>{t('deleteCancel')}</button></span> : <button type="button" className="dsh-mcp-button" disabled={busy} onClick={() => setDeleteKey(row.key)}>{t('delete')}</button>)}
                  </>}
                  {row.source !== 'custom' && <span className="dsh-mcp-tag">{t('readOnly')}</span>}
                </div>
              </li>
            )
          })}
        </ul>
      </>}
    </div>
  )
}
