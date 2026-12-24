import { DESKTOP_UPDATE_NOTIFICATION_PHASES, type DesktopUpdateNotificationPhase, type NotificationCenter, type NotificationInput } from './center.ts'
import type { NotificationLocaleKey } from './locales.ts'

export interface DesktopUpdatePresentation {
  readonly phase: 'idle' | 'checking' | DesktopUpdateNotificationPhase
  readonly version?: string
  readonly percent?: number
  readonly failure?: string
  readonly configurationError?: unknown
}

export interface DesktopUpdateBridge {
  status(): Promise<DesktopUpdatePresentation>
  open(): Promise<void>
  subscribe(listener: (state: DesktopUpdatePresentation) => void): () => void
}

interface DesktopUpdateCarrier {
  readonly protocolVersion?: number
  readonly updates?: DesktopUpdateBridge
}

export type DesktopUpdateNotificationTranslate = (key: NotificationLocaleKey, params?: Record<string, string>) => string

export function getDesktopUpdateBridge(): DesktopUpdateBridge | undefined {
  const carrier = (globalThis as typeof globalThis & { dshDesktop?: DesktopUpdateCarrier }).dshDesktop
  if (carrier?.protocolVersion !== 1) return undefined
  return carrier.updates
}

export function desktopUpdateNotification(presentation: DesktopUpdatePresentation, t: DesktopUpdateNotificationTranslate): NotificationInput | undefined {
  const phase = presentation.phase
  if (!(DESKTOP_UPDATE_NOTIFICATION_PHASES as readonly string[]).includes(phase)) return undefined
  const version = presentation.version ?? ''
  const percent = phase === 'downloading' && presentation.percent !== undefined && Number.isFinite(presentation.percent)
    ? Math.min(100, Math.max(0, presentation.percent)) : undefined
  let message = t('desktopUpdateFailed')
  if (phase === 'available') message = t('desktopUpdateAvailable', { version })
  else if (phase === 'downloading') message = t('desktopUpdateDownloading', { version })
  else if (phase === 'verifying') message = t('desktopUpdateVerifying', { version })
  else if (phase === 'installing') message = t('desktopUpdateInstalling', { version })
  else if (phase === 'ready') message = t('desktopUpdateReady', { version })
  return {
    id: `desktop-update:${version || 'current'}`,
    source: 'desktop-update',
    title: t('desktopUpdateTitle'),
    message,
    action: { type: 'desktop-update', phase: phase as DesktopUpdateNotificationPhase, ...(percent !== undefined && { percent }) },
    bubble: { persistent: true, pinned: true },
  }
}

export function desktopUpdateBubbleAction(phase: DesktopUpdateNotificationPhase, t: DesktopUpdateNotificationTranslate): string | undefined {
  if (phase === 'available') return t('update')
  if (phase === 'downloading') return t('desktopUpdateViewProgress')
  if (phase === 'ready') return t('desktopUpdateInstallRestart')
  if (phase === 'error') return t('desktopUpdateRetry')
  return undefined
}

export function installDesktopUpdateNotifications(
  center: NotificationCenter,
  t: DesktopUpdateNotificationTranslate,
  bridge: DesktopUpdateBridge | undefined = getDesktopUpdateBridge(),
): () => void {
  if (bridge === undefined) return () => {}
  let disposed = false
  let signature = ''
  const apply = (presentation: DesktopUpdatePresentation): void => {
    if (disposed) return
    const nextSignature = JSON.stringify([presentation.phase, presentation.version, presentation.percent, presentation.failure])
    if (nextSignature === signature) return
    signature = nextSignature
    if (presentation.phase === 'idle') {
      for (const record of center.getSnapshot()) if (record.source === 'desktop-update') center.dismiss(record.id)
      return
    }
    const notification = desktopUpdateNotification(presentation, t)
    if (notification === undefined) return
    const existing = center.getSnapshot().find(record => record.id === notification.id)
    for (const record of center.getSnapshot()) {
      if (record.source === 'desktop-update' && record.id !== notification.id) center.dismiss(record.id)
    }
    if (existing === undefined) center.publish(notification)
    // 旧版曾允许点叉关闭 DSH 更新气泡，新版固定不可清除，重新出现时清掉旧关闭标记
    else center.replace({ ...existing, ...notification, bubbleDismissed: false })
  }
  let unsubscribe = (): void => {}
  try {
    unsubscribe = bridge.subscribe(apply)
  } catch {
    return () => {}
  }
  void bridge.status().then(initial => {
    if (!signature) apply(initial)
  }, () => undefined)
  return () => {
    disposed = true
    unsubscribe()
  }
}
