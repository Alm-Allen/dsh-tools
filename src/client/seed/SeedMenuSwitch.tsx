import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { IconInfoOutlineRegular, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ROUTE_PREFIX } from '../../compat.ts'
import { isSeedModelFiltered } from '../../shared/seed-contracts.ts'
import {
  getSeedDisabledModelsSnapshot,
  refreshSeedDisabledModels,
  subscribeSeedDisabledModels,
} from './model-filter-store.ts'
import { NS_SEED, type SeedLocaleKey } from './locales.ts'

export interface SeedDirectoryStore {
  subscribe(callback: () => void): () => void
  getSnapshot(): ModelDirectoryState
}

export interface SeedMenuInjected {
  readonly sessionId: string
  readonly directory: SeedDirectoryStore
  readonly load: () => void
}

export type SeedMenuSwitchProps = SeedMenuInjected & {
  readonly locked: boolean
  readonly reportFailure?: (message: string) => void
  readonly t: (key: SeedLocaleKey, params?: Record<string, string>) => string
}

interface SeedStatus { enabled: boolean; defaultEnabled: boolean }
interface ApiEnvelope<T> { ok?: boolean; value?: T; error?: { message?: string } }

/** 模型菜单关闭时整块卸载；记住同 Session 的最近状态，重开时直接显示，不再先闪加载态 */
const seedStateCache = new Map<string, SeedStatus>()

function rememberSeedState(sessionId: string, state: SeedStatus): SeedStatus {
  seedStateCache.set(sessionId, state)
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

async function requestSeed(sessionId: string, init?: RequestInit): Promise<SeedStatus> {
  const response = await fetch(`${ROUTE_PREFIX}/reasoning-seed?sessionId=${encodeURIComponent(sessionId)}`, { ...init, credentials: 'same-origin' })
  const envelope = await response.json() as ApiEnvelope<SeedStatus>
  if (!response.ok || envelope.ok !== true || envelope.value === undefined) {
    throw new Error(envelope.error?.message ?? `Request failed (${response.status})`)
  }
  return envelope.value
}

export function SeedMenuSwitch({ t, sessionId, locked, directory, load, reportFailure }: SeedMenuSwitchProps): React.JSX.Element | null {
  const [status, setStatus] = useState<SeedStatus | null>(() => (
    sessionId === undefined || sessionId === '' ? null : seedStateCache.get(sessionId) ?? null
  ))
  const [saving, setSaving] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(true)
  const subscribeDirectory = useCallback((notify: () => void) => directory.subscribe(notify), [directory])
  const getDirectorySnapshot = useCallback(() => directory.getSnapshot(), [directory])
  const directoryState = useSyncExternalStore(subscribeDirectory, getDirectorySnapshot, getDirectorySnapshot)
  const disabledModelIds = useSyncExternalStore(
    subscribeSeedDisabledModels,
    getSeedDisabledModelsSnapshot,
    getSeedDisabledModelsSnapshot,
  )
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => { void refreshSeedDisabledModels() }, [])
  useEffect(() => {
    if (sessionId === undefined || sessionId === '') { setStatus(null); setUnavailable(true); return }
    let cancelled = false
    setStatus(seedStateCache.get(sessionId) ?? null)
    setUnavailable(false)
    void requestSeed(sessionId).then((next) => {
      const known = rememberSeedState(sessionId, next)
      if (!cancelled) setStatus(known)
    }, () => { if (!cancelled) setUnavailable(true) })
    return () => { cancelled = true }
  }, [sessionId])
  const toggle = useCallback(() => {
    if (sessionId === undefined || sessionId === '' || status === null || saving) return
    const next = !status.enabled
    setSaving(true)
    void requestSeed(sessionId, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, enabled: next }) })
      .then(nextStatus => {
        const known = rememberSeedState(sessionId, nextStatus)
        if (!mounted.current) return
        setStatus(known)
        if (nextStatus.enabled !== next) reportFailure?.(t('seedFailed'))
      }, () => { if (mounted.current) reportFailure?.(t('seedFailed')) })
      .finally(() => { if (mounted.current) setSaving(false) })
  }, [saving, sessionId, status, reportFailure, t])
  // 被精简思考过滤的模型不插入示范，菜单里也不露出开关，避免拨动后实际不生效
  if (isSeedModelFiltered(directoryState.current?.model, disabledModelIds)) return null
  if (sessionId === undefined || sessionId === '') return null
  const loading = status === null && !unavailable
  return <div style={{ ...rowStyle, opacity: unavailable ? 0.6 : undefined }} aria-busy={loading || undefined}>
    <span style={labelStyle}>
      <span>{t('seedTitle')}</span>
      <Tooltip label={t('seedDescription')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
        <button type="button" style={infoStyle} aria-label={t('seedDescription')}><IconInfoOutlineRegular size={11} aria-hidden="true" /></button>
      </Tooltip>
      {loading && <span style={statusStyle} role="status">{t('seedLoading')}</span>}
      {unavailable && <span style={statusStyle} role="status">{t('seedUnavailable')}</span>}
    </span>
    {status !== null && <Switch
      checked={status.enabled}
      disabled={saving || unavailable || locked}
      label={t('seedTitle')}
      onChange={toggle}
    />}
  </div>
}
