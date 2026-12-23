import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { NotificationCenter, NotificationRecord } from './center.ts'
import { BellIcon } from './BellIcon.tsx'
import { NotificationItem } from './NotificationItem.tsx'
import type { NotificationLocaleKey } from './locales.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface NotificationBellProps {
  readonly wide: boolean
  readonly center: NotificationCenter
  readonly openBundle: (packageName: string) => void
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

const footerRootStyle: React.CSSProperties = { display: 'flex', height: 0, justifyContent: 'flex-end', pointerEvents: 'none', position: 'relative', width: '100%', zIndex: 1 }
const railRootStyle: React.CSSProperties = { display: 'flex', justifyContent: 'center' }
const bellButtonStyle: React.CSSProperties = {
  color: 'inherit',
  alignItems: 'center', background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)',
  cursor: 'pointer', display: 'inline-flex', justifyContent: 'center', padding: 0, position: 'relative',
}
const dotStyle: React.CSSProperties = {
  background: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)', borderRadius: '50%', cornerShape: 'round',
  height: 6, position: 'absolute', insetInlineEnd: 2, top: 2, width: 6,
}
const panelStyle: React.CSSProperties = {
  boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 2px 2px', width: 336, maxWidth: '100%',
}
const headerStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', justifyContent: 'space-between', padding: '2px 6px 4px' }
const titleStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-primary)', fontSize: 15, fontWeight: 600, lineHeight: '22px' }
const countStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 }
const streamStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 330, overflowY: 'auto' }
const emptyStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, lineHeight: '20px', padding: '14px 8px 16px', textAlign: 'center' }
const headerActionsStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', gap: 8 }
const headerActionStyle: React.CSSProperties = {
  background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)', color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, lineHeight: '18px', padding: '3px 4px',
}
const liveStatusStyle: React.CSSProperties = {
  border: 0, clip: 'rect(0 0 0 0)', height: 1, margin: -1, overflow: 'hidden', padding: 0, position: 'absolute', whiteSpace: 'nowrap', width: 1,
}

export function NotificationBell({ wide, center, openBundle, t }: NotificationBellProps): React.JSX.Element | null {
  const notifications = useSyncExternalStore(center.subscribe, center.getSnapshot, center.getSnapshot)
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState(false)
  const bellRef = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ top: 12, right: 6 })
  const onClose = useCallback(() => { setOpen(false) }, [])
  const onActivate = useCallback((record: NotificationRecord): void => {
    if (record.action?.type === 'open-plugin') {
      setOpen(false)
      openBundle(record.action.packageName)
    }
  }, [openBundle])
  const hasNotifications = notifications.length > 0
  const label = hasNotifications ? t('bellWithNotifications', { count: String(notifications.length) }) : t('bell')
  const announcement = hasNotifications
    ? t('notificationAnnouncement', { title: notifications[0].title, count: String(notifications.length) }) : ''
  const onClearAll = (): void => {
    center.clearAll()
    bellRef.current?.focus({ preventScroll: true })
  }

  useClientLayoutEffect(() => {
    if (!wide) return
    const button = bellRef.current
    const root = button?.offsetParent as HTMLElement | null
    const settings = button?.ownerDocument.querySelector<HTMLElement>('[data-slot="sidebar.settings"]')
    const account = settings?.querySelector<HTMLButtonElement>('[data-slot="settings.launcher"] button')
    if (button === null || root === null || account === null || account === undefined) return
    const originalPaddingRight = account.style.paddingRight
    // 账号行的文字区要给叠在其右端的铃铛留出空间
    account.style.paddingRight = '32px'
    const measure = (): void => {
      const rootRect = root.getBoundingClientRect()
      const accountRect = account.getBoundingClientRect()
      const next = {
        top: Math.round(accountRect.top + (accountRect.height - 30) / 2 - rootRect.top),
        right: Math.round(Math.max(4, rootRect.right - accountRect.right + 4)),
      }
      setPlacement(current => current.top === next.top && current.right === next.right ? current : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(account)
    observer.observe(root)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
      account.style.paddingRight = originalPaddingRight
    }
  }, [wide])
  return <div style={wide ? footerRootStyle : railRootStyle} data-plugin-notification-bell="">
    <span role="status" aria-live="polite" aria-atomic="true" style={liveStatusStyle}>{announcement}</span>
    <Menu open={open} onClose={onClose} side="top" align="end" portal
      anchor={<Tooltip label={label} side="top" delayMs={300}>
        <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open}
          ref={bellRef}
          data-notifications={hasNotifications ? 'true' : 'false'}
          style={{
            ...bellButtonStyle,
            ...(wide
              ? { height: 30, width: 30, position: 'absolute', top: placement.top, insetInlineEnd: placement.right, pointerEvents: 'auto' }
              : { height: 36, width: 36, borderRadius: 'var(--dsw-radius-md)' }),
            ...(hovered ? { background: 'var(--dsw-alias-interactive-bg-hover)' } : {}),
          }}
          onClick={() => setOpen(value => !value)}
          onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        >
          <BellIcon ringOn={notifications} />
          {hasNotifications && <span style={dotStyle} data-plugin-notification-dot="" aria-hidden="true" />}
        </button>
      </Tooltip>}
    >
      <div style={panelStyle} data-plugin-notification-center="">
        {hasNotifications
          ? <>
              <div style={headerStyle}>
                <span style={titleStyle}>{t('centerTitle')}</span>
                <span style={headerActionsStyle}>
                  <span style={countStyle}>{t('notificationCount', { count: String(notifications.length) })}</span>
                  <button type="button" style={headerActionStyle} onClick={onClearAll}>{t('clearAll')}</button>
                </span>
              </div>
              <div style={streamStyle} role="group" aria-label={t('centerTitle')}>
                {notifications.map((record, index) => <NotificationItem key={record.id} record={record} index={index} onActivate={onActivate} />)}
              </div>
            </>
          : <div style={emptyStyle}>{t('empty')}</div>}
      </div>
    </Menu>
  </div>
}
