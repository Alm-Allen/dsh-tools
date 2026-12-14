import { useCallback, useEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconInfoOutlineRegular, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ROUTE_PREFIX } from '../../compat.ts'
import { NS_SEED } from './locales.ts'

export type SeedMenuSwitchProps = PropsRuntime<'conversation.input.model.options'>
  & PropsLocale<typeof NS_SEED>
  & { readonly sessionId?: string }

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

export function SeedMenuSwitch({ t, sessionId, locked }: SeedMenuSwitchProps): React.JSX.Element | null {
  const [status, setStatus] = useState<SeedStatus | null>(() => (
    sessionId === undefined || sessionId === '' ? null : seedStateCache.get(sessionId) ?? null
  ))
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (sessionId === undefined || sessionId === '') { setStatus(null); setUnavailable(true); return }
    let cancelled = false
    setStatus(seedStateCache.get(sessionId) ?? null)
    setUnavailable(false); setFailed(false)
    void requestSeed(sessionId).then((next) => {
      const known = rememberSeedState(sessionId, next)
      if (!cancelled) setStatus(known)
    }, () => { if (!cancelled) setUnavailable(true) })
    return () => { cancelled = true }
  }, [sessionId])
  const toggle = useCallback(() => {
    if (sessionId === undefined || sessionId === '' || status === null || saving) return
    const next = !status.enabled
    setSaving(true); setFailed(false)
    void requestSeed(sessionId, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, enabled: next }) })
      .then((nextStatus) => { const known = rememberSeedState(sessionId, nextStatus); if (mounted.current) { setStatus(known); setFailed(nextStatus.enabled !== next) } }, () => { if (mounted.current) setFailed(true) })
      .finally(() => { if (mounted.current) setSaving(false) })
  }, [saving, sessionId, status])
  if (sessionId === undefined || sessionId === '') return null
  const loading = status === null && !unavailable
  return <div style={{ ...rowStyle, opacity: unavailable ? 0.6 : undefined }} aria-busy={loading || undefined}>
    <span style={labelStyle}>
      <span>{t('seedTitle')}</span>
      <Tooltip label={t('seedDescription')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
        <button type="button" style={infoStyle} aria-label={t('seedDescription')}><IconInfoOutlineRegular size={11} aria-hidden="true" /></button>
      </Tooltip>
      {loading && <span style={statusStyle} role="status">{t('seedLoading')}</span>}
      {failed && <span style={statusStyle} role="status">{t('seedFailed')}</span>}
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
