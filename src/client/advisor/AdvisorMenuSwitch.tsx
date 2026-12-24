import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { IconInfoOutlineRegular, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ADVISOR_STATE_PATH, type AdvisorStateDto } from '../../shared/advisor-contracts.ts'
import { isSameAdvisorModel } from '../../shared/advisor-model-match.ts'
import type { AdvisorLocaleKey } from './locales.ts'

type AdvisorPatch = { enabled?: boolean | null }
export interface AdvisorApi {
  read(sessionId: string): Promise<AdvisorStateDto>
  write(sessionId: string, patch: AdvisorPatch): Promise<AdvisorStateDto>
}

export interface AdvisorModelDirectoryState {
  readonly current: { readonly provider: string; readonly model: string } | null
}

export interface AdvisorDirectoryStore {
  subscribe(listener: () => void): () => void
  getSnapshot(): AdvisorModelDirectoryState
}

export interface AdvisorMenuSwitchProps {
  readonly sessionId?: string
  readonly directory?: AdvisorDirectoryStore
  readonly load?: () => void
  readonly locked?: boolean
  readonly dismiss?: () => void
  readonly reportFailure?: (message: string) => void
  readonly t: (key: AdvisorLocaleKey, params?: Record<string, string>) => string
  readonly openSettings?: () => void
  readonly api?: AdvisorApi
}

async function call(url: string, init?: RequestInit): Promise<AdvisorStateDto> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' })
  const envelope = await response.json().catch(() => null) as {
    ok?: boolean
    value?: AdvisorStateDto
    error?: { message?: string } | string
  } | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) {
    const detail = typeof envelope?.error === 'string' ? envelope.error : envelope?.error?.message
    throw new Error(detail ?? `HTTP ${response.status}`)
  }
  return envelope.value
}

export const advisorApi: AdvisorApi = {
  read: (sessionId) => call(`${ADVISOR_STATE_PATH}?session=${encodeURIComponent(sessionId)}`),
  write: (sessionId, patch) => call(ADVISOR_STATE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, ...patch }),
  }),
}

/** 模型菜单关闭时整块卸载；记住同 Session 的最近状态，重开时直接显示 */
const advisorStateCache = new Map<string, AdvisorStateDto>()

function rememberAdvisorState(state: AdvisorStateDto): AdvisorStateDto {
  advisorStateCache.set(state.sessionId, state)
  return state
}

const rowStyle: React.CSSProperties = {
  alignItems: 'center',
  borderRadius: 'var(--dsw-radius-md)',
  color: 'var(--dsw-alias-label-primary)',
  display: 'flex',
  fontSize: 13,
  gap: 16,
  justifyContent: 'space-between',
  lineHeight: '20px',
  minHeight: 34,
  padding: '0 8px',
}

const labelStyle: React.CSSProperties = {
  alignItems: 'center',
  display: 'inline-flex',
  gap: 6,
  minWidth: 0,
}

const infoStyle: React.CSSProperties = {
  alignItems: 'center',
  background: 'transparent',
  border: 0,
  color: 'var(--dsw-alias-label-tertiary)',
  cursor: 'pointer',
  display: 'inline-flex',
  padding: 0,
}

const statusStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
  marginLeft: 4,
}

/** 模型菜单根行：顾问只做会话开关，模型和思考强度统一在插件配置页设置 */
export function AdvisorMenuSwitch(props: AdvisorMenuSwitchProps): React.JSX.Element | null {
  const sessionId = props.sessionId ?? ''
  const api = props.api ?? advisorApi
  const [state, setState] = useState<AdvisorStateDto | null>(() => (
    sessionId === '' ? null : advisorStateCache.get(sessionId) ?? null
  ))
  const [saving, setSaving] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (sessionId === '') { setState(null); setUnavailable(true); return }
    let cancelled = false
    setState(advisorStateCache.get(sessionId) ?? null)
    setUnavailable(false)
    void api.read(sessionId).then((value) => {
      rememberAdvisorState(value)
      if (!cancelled) setState(value)
    }, () => { if (!cancelled) setUnavailable(true) })
    return () => { cancelled = true }
  }, [api, sessionId])
  const directory = props.directory
  const subscribeDirectory = useCallback((listener: () => void) => directory?.subscribe(listener) ?? (() => undefined), [directory])
  const getDirectorySnapshot = useCallback(() => directory?.getSnapshot(), [directory])
  const directoryState = useSyncExternalStore(subscribeDirectory, getDirectorySnapshot, getDirectorySnapshot)
  useEffect(() => { props.load?.() }, [props.load])
  const { locked, reportFailure, t } = props
  const sameModel = state !== null && isSameAdvisorModel(directoryState?.current?.model, state.selection?.model)
  const toggle = useCallback(() => {
    if (sessionId === '' || state === null || saving || locked || sameModel) return
    const enabled = !state.enabled
    setSaving(true)
    void api.write(sessionId, { enabled }).then((value) => {
      rememberAdvisorState(value)
      if (!mounted.current) return
      setState(value)
      if (value.enabled !== enabled) reportFailure?.(t('switchMismatch'))
    }, (error: unknown) => {
      if (!mounted.current) return
      const message = error instanceof Error ? error.message : String(error)
      reportFailure?.(t('failed', { message }))
    }).finally(() => { if (mounted.current) setSaving(false) })
  }, [api, locked, reportFailure, sameModel, saving, sessionId, state, t])

  if (sessionId === '') return null
  const loading = state === null && !unavailable
  const checked = (state?.enabled ?? false) && !sameModel
  return <div style={{ ...rowStyle, opacity: unavailable ? 0.6 : undefined }} aria-busy={loading || saving || undefined}>
    <span style={labelStyle}>
      <span>{props.t('label')}</span>
      <Tooltip label={props.t('switchHint')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
        <button type="button" style={infoStyle} aria-label={props.t('openSettings')}
          onClick={() => { props.dismiss?.(); props.openSettings?.() }}>
          <IconInfoOutlineRegular size={11} aria-hidden="true" />
        </button>
      </Tooltip>
      {loading && <span style={statusStyle} role="status">{props.t('loadingSummary')}</span>}
      {unavailable && <span style={statusStyle} role="status">{props.t('unavailableSummary')}</span>}
      {sameModel && <span style={statusStyle} role="status">{props.t('sameModelDisabled')}</span>}
    </span>
    <Switch
      checked={checked}
      disabled={props.locked || saving || state === null || unavailable || sameModel}
      label={props.t('label')}
      onChange={toggle}
    />
  </div>
}
