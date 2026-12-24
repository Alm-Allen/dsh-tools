import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, FishLogo, IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { NotificationLocaleKey } from './locales.ts'
import { BellIcon } from './BellIcon.tsx'
import type { NotificationRecord } from './center.ts'
import { desktopUpdateBubbleAction } from './desktop-updates.ts'
import { DesktopUpdateProgress } from './DesktopUpdateProgress.tsx'
import { notificationMetaTextStyle, notificationMessageTextStyle, notificationPrimaryButtonProps, notificationSecondaryButtonProps, notificationTitleTextStyle } from './notification-styles.ts'
import { pluginRestartReasonKey } from './notification-restart.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const itemStyle: React.CSSProperties = {
  alignItems: 'flex-start', background: 'transparent', border: '0.5px solid var(--dsw-alias-border-l1)',
  borderRadius: 'var(--dsw-radius-md)', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)',
  display: 'flex', flexDirection: 'column', fontFamily: 'inherit', fontSize: 14, gap: 8, lineHeight: '22px',
  padding: '10px', textAlign: 'start', width: '100%',
}
const itemIconStyle: React.CSSProperties = {
  position: 'relative',
  alignItems: 'center', background: 'var(--dsw-alias-bg-skeleton)', borderRadius: 'var(--dsw-radius-md)',
  color: 'var(--dsw-alias-label-secondary)', display: 'inline-flex', flex: 'none', height: 30, justifyContent: 'center', width: 30,
}
const itemTextStyle: React.CSSProperties = { display: 'flex', flex: 1, flexDirection: 'column', gap: 2, minWidth: 0 }
const itemHeadingStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', gap: 8, justifyContent: 'space-between' }
const itemTitleStyle: React.CSSProperties = notificationTitleTextStyle
const itemTimeStyle: React.CSSProperties = { ...notificationMetaTextStyle, flex: 'none' }
const itemMessageStyle: React.CSSProperties = notificationMessageTextStyle
const itemActionsStyle: React.CSSProperties = { alignSelf: 'flex-end', display: 'flex', gap: 6 }
const itemSideActionStyle: React.CSSProperties = { display: 'flex', flex: 'none' }

function formatNotificationTime(value: number): string {
  const date = new Date(value)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

interface NotificationItemProps {
  readonly record: NotificationRecord
  readonly index: number
  readonly markRead: (id: string) => void
  readonly onActivate: (record: NotificationRecord) => void
  readonly updatePlugin: (record: NotificationRecord) => Promise<void>
  readonly openDesktopUpdate?: () => void
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

export function notificationItemActionable(record: NotificationRecord): boolean {
  return record.action !== undefined && record.action.type !== 'desktop-update'
}

export function NotificationItem({ record, index, markRead, onActivate, updatePlugin, openDesktopUpdate, t }: NotificationItemProps): React.JSX.Element {
  const container = useRef<HTMLDivElement>(null)
  const [confirm, setConfirm] = useState(false)
  const [updating, setUpdating] = useState(false)
  const plugin = record.action?.type === 'open-plugin' ? record.action : undefined
  const target = plugin?.update
  const pluginRestart = plugin?.restart
  const desktopUpdate = record.action?.type === 'desktop-update' ? record.action : undefined
  const desktopActionLabel = desktopUpdate === undefined ? undefined : desktopUpdateBubbleAction(desktopUpdate.phase, t)
  const initialIndex = useRef(index)
  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)
  const actionable = notificationItemActionable(record)

  useClientLayoutEffect(() => {
    const card = container.current
    if (!card || initialIndex.current >= 6 || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // 位移或放大超过原尺寸会让滚动容器短暂溢出
    const enter = card.animate([
      { opacity: 0, transform: 'scale(.96)', easing: 'cubic-bezier(.2,.72,.28,1)' },
      { opacity: 1, transform: 'scale(1)', offset: .62, easing: 'ease-in-out' },
      { opacity: 1, transform: 'scale(.995)', offset: .8, easing: 'ease-out' },
      { opacity: 1, transform: 'none' },
    ], { duration: 310, delay: initialIndex.current * 22, fill: 'backwards' })
    return () => enter.cancel()
  }, [])

  const release = (): void => setPressed(false)
  return <div data-notification-id={record.id} ref={container}
    data-notification-unread={record.read ? undefined : ''} onClickCapture={() => markRead(record.id)}
    style={{
      ...itemStyle,
      ...(desktopActionLabel === undefined ? {} : { alignItems: 'center', flexDirection: 'row' }),
      ...(actionable && hovered ? { background: 'var(--dsw-alias-interactive-bg-hover)' } : {}),
      scale: pressed ? '.975' : '1',
      transition: pressed ? 'scale 85ms ease-out' : 'scale 240ms cubic-bezier(.2,1,.4,1)',
    }}
  >
    <button type="button" role="menuitem" disabled={!actionable} onClick={() => { if (actionable) onActivate(record) }}
      style={{ display: 'flex', padding: 0, border: 0, background: 'transparent', gap: 10, textAlign: 'start',
        alignItems: 'flex-start', color: 'inherit', font: 'inherit', width: '100%', cursor: actionable ? 'pointer' : 'default',
        ...(desktopActionLabel === undefined ? {} : { flex: '1 1 0', minWidth: 0, width: 'auto' }) }}
      onPointerDown={event => { if (actionable && event.button === 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) setPressed(true) }}
      onPointerUp={release} onPointerCancel={release} onPointerLeave={release} onBlur={release}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <span style={itemIconStyle} aria-hidden="true">
        {record.source === 'desktop-update' && <FishLogo size={22} />}
        {record.source === 'plugin-update' && <IconDownloadOutlineRegular size={16} />}
        {record.source !== 'desktop-update' && record.source !== 'plugin-update' && <BellIcon size={16} />}
        {!record.read && <span style={{
          position: 'absolute', top: 1, insetInlineEnd: 1, width: 5, height: 5, borderRadius: '50%',
          background: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)',
        }} />}
      </span>
      <span style={itemTextStyle}>
        <span style={itemHeadingStyle}><span style={itemTitleStyle}>{record.title}</span><span style={itemTimeStyle}>{formatNotificationTime(record.createdAt)}</span></span>
        <span style={itemMessageStyle}>{record.message}</span>
        {pluginRestart !== undefined && <span data-notification-restart-reason="" style={notificationMetaTextStyle}>{t(pluginRestartReasonKey(pluginRestart.reason))}</span>}
        {desktopUpdate && <DesktopUpdateProgress record={record} />}
      </span>
    </button>
    {target && plugin && <>
      {confirm && <span style={itemMessageStyle}>
        {t('updateConfirm', { name: plugin.packageName, from: target.from, to: target.to })}
      </span>}
      <div style={itemActionsStyle}>
        {confirm && <Button {...notificationSecondaryButtonProps} onClick={() => setConfirm(false)}>{t('cancelUpdate')}</Button>}
        <Button {...notificationPrimaryButtonProps} disabled={updating} onClick={() => {
          if (!confirm) return setConfirm(true)
          setConfirm(false)
          setUpdating(true)
          void updatePlugin(record).finally(() => setUpdating(false))
        }}>{t(updating ? 'updating' : confirm ? 'confirmUpdate' : 'update')}</Button>
      </div>
    </>}
    {desktopActionLabel !== undefined && <div style={itemSideActionStyle}>
      <Button {...notificationPrimaryButtonProps} disabled={openDesktopUpdate === undefined} onClick={() => openDesktopUpdate?.()}>
        {desktopActionLabel}
      </Button>
    </div>}
  </div>
}
