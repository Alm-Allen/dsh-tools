import { useCallback, useEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { IconInfoOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { ROUTE_PREFIX } from '../../compat.ts'
import { NS_SEED } from './locales.ts'

export type SeedMenuSwitchProps = PropsRuntime<'conversation.input.model.options'>
  & PropsLocale<typeof NS_SEED>
  & { readonly sessionId?: string }

interface SeedStatus { enabled: boolean; defaultEnabled: boolean }
interface ApiEnvelope<T> { ok?: boolean; value?: T; error?: { message?: string } }

async function requestSeed(sessionId: string, init?: RequestInit): Promise<SeedStatus> {
  const response = await fetch(`${ROUTE_PREFIX}/reasoning-seed?sessionId=${encodeURIComponent(sessionId)}`, { ...init, credentials: 'same-origin' })
  const envelope = await response.json() as ApiEnvelope<SeedStatus>
  if (!response.ok || envelope.ok !== true || envelope.value === undefined) {
    throw new Error(envelope.error?.message ?? `Request failed (${response.status})`)
  }
  return envelope.value
}

export function SeedMenuSwitch({ t, sessionId, locked }: SeedMenuSwitchProps): React.JSX.Element | null {
  const [enabled, setEnabled] = useState(true)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    if (sessionId === undefined || sessionId === '') { setLoading(false); setUnavailable(true); return }
    let cancelled = false
    setLoading(true); setUnavailable(false); setFailed(false)
    void requestSeed(sessionId).then((status) => { if (!cancelled) { setEnabled(status.enabled); setLoading(false) } }, () => { if (!cancelled) { setUnavailable(true); setLoading(false) } })
    return () => { cancelled = true }
  }, [sessionId])
  const toggle = useCallback(() => {
    if (sessionId === undefined || sessionId === '' || saving) return
    const next = !enabled
    setSaving(true); setFailed(false)
    void requestSeed(sessionId, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, enabled: next }) })
      .then((status) => { if (mounted.current) { setEnabled(status.enabled); setFailed(status.enabled !== next) } }, () => { if (mounted.current) setFailed(true) })
      .finally(() => { if (mounted.current) setSaving(false) })
  }, [enabled, saving, sessionId])
  if (sessionId === undefined || sessionId === '') return null
  return <div className="dsh-tools-seed-row" data-unavailable={unavailable}>
    <span className="dsh-tools-seed-label">
      <span>{t('seedTitle')}</span>
      <Tooltip label={t('seedDescription')} side="top" delayMs={300} maxWidth={300} portal openOnClick>
        <button type="button" className="dsh-tools-seed-info" aria-label={t('seedDescription')}><IconInfoOutlineRegular size={11} aria-hidden="true" /></button>
      </Tooltip>
      {failed && <span className="dsh-tools-seed-status" role="status">{t('seedFailed')}</span>}
      {unavailable && <span className="dsh-tools-seed-status" role="status">{t('seedUnavailable')}</span>}
    </span>
    <button type="button" role="switch" aria-checked={enabled} aria-label={t('seedTitle')} className="dsh-tools-seed-switch" disabled={loading || saving || unavailable || locked} onClick={toggle} />
  </div>
}
