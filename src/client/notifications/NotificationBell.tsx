import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Menu, Tooltip, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives'
import { observeUnreadCards } from './read-visibility.ts'
import type { NotificationCenter, NotificationRecord } from './center.ts'
import { BellIcon } from './BellIcon.tsx'
import { NotificationItem } from './NotificationItem.tsx'
import type { NotificationLocaleKey } from './locales.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface NotificationBellProps {
  readonly wide: boolean
  readonly center: NotificationCenter
  readonly openBundle: (packageName: string) => void
  readonly openSession: (id: string) => void
  readonly updatePlugin: (record: NotificationRecord) => Promise<void>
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
const headerActionsStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', gap: 8 }
const headerActionStyle: React.CSSProperties = {
  background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)', color: 'var(--dsw-alias-label-secondary)',
  cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, lineHeight: '18px', padding: '3px 4px',
}
const liveStatusStyle: React.CSSProperties = {
  border: 0, clip: 'rect(0 0 0 0)', height: 1, margin: -1, overflow: 'hidden', padding: 0, position: 'absolute', whiteSpace: 'nowrap', width: 1,
}
const emptyBubbleTailTipInset = 11

function EmptyBubble({ anchor, text }: { anchor: HTMLButtonElement; text: string }): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => {
      const rect = anchor.getBoundingClientRect()
      const x = rect.left + rect.width / 2
      // 尾巴尖端在气泡右缘内 11px，用尖端对齐铃铛中心而不是用气泡外框
      const left = Math.max(-8, Math.min(x - el.offsetWidth + emptyBubbleTailTipInset, window.innerWidth - el.offsetWidth - 8))
      el.style.left = `${left}px`
      el.style.top = `${rect.top - el.offsetHeight - 10}px`
    }
    position()
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
    }
  }, [anchor, text])
  return createPortal(<div ref={bubble} aria-hidden="true" data-notification-empty-bubble=""
    style={{ position: 'fixed', width: 'max-content', maxWidth: 'calc(100vw + 8px)', zIndex: 1100, pointerEvents: 'none' }}>
    <UserMessageBubble style={{ position: 'relative' }}>
      {text}
      <svg aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

export function NotificationBell({ wide, center, openBundle, openSession, updatePlugin, t }: NotificationBellProps): React.JSX.Element | null {
  const notifications = useSyncExternalStore(center.subscribe, center.getSnapshot, center.getSnapshot)
  const [open, setOpen] = useState(false)
  const [emptyPulse, setEmptyPulse] = useState(0)
  const [stream, setStream] = useState<HTMLDivElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const bellRef = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ top: 12, right: 6 })
  const onClose = useCallback(() => { setOpen(false) }, [])
  const onActivate = useCallback((record: NotificationRecord): void => {
    const action = record.action
    if (!action) return
    setOpen(false)
    if (action.type === 'open-session') openSession(action.sessionId)
    else openBundle(action.packageName)
  }, [openBundle, openSession])
  const hasNotifications = notifications.length > 0
  const unread = notifications.filter(record => !record.read)
  const announced = useRef(new Set(notifications.map(record => record.id)))
  const newestArrival = notifications.find(record => !record.read && !announced.current.has(record.id))
  const label = unread.length ? t('bellWithNotifications', { count: String(unread.length) }) : t('bell')
  const showEmpty = !hasNotifications && emptyPulse > 0
  const announcement = showEmpty ? t('empty') : newestArrival
    ? t('notificationAnnouncement', { title: newestArrival.title, count: String(unread.length) }) : ''
  useEffect(() => {
    const current = new Set(notifications.map(record => record.id))
    for (const id of announced.current) if (!current.has(id)) announced.current.delete(id)
    for (const id of current) announced.current.add(id)
  }, [notifications])
  const onBellClick = () => {
    if (hasNotifications) setOpen(value => !value)
    else setEmptyPulse(value => value + 1)
  }
  useEffect(() => {
    if (!hasNotifications) setOpen(false)
    if (!emptyPulse) return
    if (hasNotifications) return setEmptyPulse(0)
    const timer = setTimeout(() => setEmptyPulse(0), 2000)
    return () => clearTimeout(timer)
  }, [hasNotifications, emptyPulse])
  useEffect(() => {
    if (open && stream && unread.length) return observeUnreadCards(stream, center)
  }, [open, stream, center, notifications])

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
    <Menu open={open && hasNotifications} onClose={onClose} side="top" align="end" portal
      anchor={<Tooltip label={label} side="top" delayMs={300} disabled={showEmpty || open}>
        <button type="button" aria-label={label} aria-haspopup={hasNotifications ? 'menu' : undefined} aria-expanded={hasNotifications ? open : undefined}
          ref={bellRef}
          data-notifications={hasNotifications ? 'true' : 'false'}
          style={{
            ...bellButtonStyle,
            ...(wide
              ? { height: 30, width: 30, position: 'absolute', top: placement.top, insetInlineEnd: placement.right, pointerEvents: 'auto' }
              : { height: 36, width: 36, borderRadius: 'var(--dsw-radius-md)' }),
            ...(hovered ? { background: 'var(--dsw-alias-interactive-bg-hover)' } : {}),
          }}
          onClick={onBellClick}
          onKeyDown={event => { if (event.key === 'Escape') setEmptyPulse(0) }}
          onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
        >
          <BellIcon ringOn={notifications} emptyPulse={showEmpty ? emptyPulse : 0} />
          {unread.length > 0 && <span style={dotStyle} data-plugin-notification-dot="" aria-hidden="true" />}
        </button>
      </Tooltip>}
    >
      {hasNotifications && <div style={panelStyle} data-plugin-notification-center="">
        <div style={headerStyle}>
          <span style={titleStyle}>{t('centerTitle')}</span>
          <span style={headerActionsStyle}>
            <span style={countStyle}>{t('notificationCount', { count: String(notifications.length) })}</span>
            <button type="button" style={headerActionStyle} onClick={onClearAll}>{t('clearAll')}</button>
          </span>
        </div>
        <div ref={setStream} style={streamStyle} role="group" aria-label={t('centerTitle')}>
          {notifications.map((record, index) => <NotificationItem key={record.id} record={record} index={index}
            markRead={center.markRead} onActivate={onActivate} updatePlugin={updatePlugin} t={t} />)}
        </div>
      </div>}
    </Menu>
    {showEmpty && bellRef.current && <EmptyBubble key={emptyPulse} anchor={bellRef.current} text={t('empty')} />}
  </div>
}
