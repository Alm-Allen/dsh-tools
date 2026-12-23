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
const bubbleTailTipRatio = 17 / 20
export const NOTIFICATION_BUBBLE_FONT_SIZE = 14
const bubbleTextStyle: React.CSSProperties = { boxSizing: 'border-box', fontSize: NOTIFICATION_BUBBLE_FONT_SIZE, lineHeight: '22px' }
export const NOTIFICATION_BUBBLE_LIFETIME_MS = 4000
export const NOTIFICATION_BUBBLE_COOLDOWN_MS = 1500

export function newestUnannouncedNotification(
  notifications: readonly NotificationRecord[],
  announced: ReadonlySet<string>,
): NotificationRecord | undefined {
  return notifications.find(record => !record.read && !announced.has(record.id))
}

export function bubbleCooldownRemaining(shownAt: number, now = Date.now()): number {
  return Math.min(NOTIFICATION_BUBBLE_COOLDOWN_MS, Math.max(0, shownAt + NOTIFICATION_BUBBLE_COOLDOWN_MS - now))
}

export function bubbleFrameLeft(centerX: number, bubbleWidth: number, viewportWidth: number): number {
  return Math.max(8, Math.min(centerX - bubbleWidth / 2, viewportWidth - bubbleWidth - 8))
}

function positionBubbleAbove(bubble: HTMLElement, anchor: HTMLButtonElement): void {
  const anchorRect = anchor.getBoundingClientRect()
  const bubbleRect = bubble.getBoundingClientRect()
  const centerX = anchorRect.left + anchorRect.width / 2
  const width = Math.max(bubbleRect.width, bubble.scrollWidth)
  const left = bubbleFrameLeft(centerX, width, window.innerWidth)
  bubble.style.left = `${left}px`
  bubble.style.top = `${anchorRect.top - bubbleRect.height - 10}px`
  const tail = bubble.querySelector('svg')
  if (tail === null) return
  // 气泡受视口夹住时不能靠移动整个气泡对尾巴，改在气泡内部单独把尾巴的尖端移到铃铛中心
  const tailWidth = tail.getBoundingClientRect().width || 20
  const tailLeft = centerX - left - tailWidth * bubbleTailTipRatio
  tail.style.right = 'auto'
  tail.style.left = `${Math.max(4, Math.min(tailLeft, width - tailWidth - 4))}px`
}


function EmptyBubble({ anchor, text }: { anchor: HTMLButtonElement; text: string }): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => positionBubbleAbove(el, anchor)
    position()
    window.addEventListener('resize', position)
    return () => {
      window.removeEventListener('resize', position)
    }
  }, [anchor, text])
  return createPortal(<div ref={bubble} aria-hidden="true" data-notification-empty-bubble=""
    style={{ position: 'fixed', width: 'max-content', maxWidth: 'calc(100vw + 8px)', zIndex: 1100, pointerEvents: 'none' }}>
    <UserMessageBubble style={{ position: 'relative', ...bubbleTextStyle }}>
      {text}
      <svg aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

function ArrivalBubble({ anchor, record, onOpen, t }: {
  readonly anchor: HTMLButtonElement
  readonly record: NotificationRecord
  readonly onOpen: () => void
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => positionBubbleAbove(el, anchor)
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [anchor, record.id])
  return createPortal(<div ref={bubble} role="button" tabIndex={0} data-notification-arrival-bubble=""
    aria-label={`${t('notificationBubbleSummary', { title: record.title, message: record.message })} ${t('notificationBubbleHint')}`}
    aria-haspopup="menu" onClick={onOpen}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      onOpen()
    }}
    style={{
      background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-xl)', color: 'inherit', cursor: 'pointer',
      font: 'inherit', padding: 0, pointerEvents: 'auto', position: 'fixed', textAlign: 'start',
      width: 'max-content', maxWidth: 'min(560px, calc(100vw - 16px))', zIndex: 1100,
    }}>
    <UserMessageBubble style={{ position: 'relative', ...bubbleTextStyle }}>
      <span style={{ display: 'block', overflowWrap: 'anywhere' }}>
        {t('notificationBubbleSummary', { title: record.title, message: record.message })}
      </span>
      <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'block' }}>
        {t('notificationBubbleHint')}
      </span>
      <svg aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

export function NotificationBell({ wide, center, openBundle, openSession, updatePlugin, t }: NotificationBellProps): React.JSX.Element | null {
  const notifications = useSyncExternalStore(center.subscribe, center.getSnapshot, center.getSnapshot)
  const [open, setOpen] = useState(false)
  const [emptyPulse, setEmptyPulse] = useState(0)
  const [arrivalBubble, setArrivalBubble] = useState<NotificationRecord | null>(null)
  const [arrivalQueue, setArrivalQueue] = useState<NotificationRecord[]>([])
  const [stream, setStream] = useState<HTMLDivElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const bellRef = useRef<HTMLButtonElement>(null)
  const arrivalShownAt = useRef(0)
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
  const newestArrival = newestUnannouncedNotification(notifications, announced.current)
  const label = unread.length ? t('bellWithNotifications', { count: String(unread.length) }) : t('bell')
  const showEmpty = !hasNotifications && emptyPulse > 0
  const announcement = showEmpty ? t('empty') : newestArrival
    ? t('notificationAnnouncement', { title: newestArrival.title, count: String(unread.length) }) : ''
  useEffect(() => {
    const current = new Set(notifications.map(record => record.id))
    const fresh = notifications.filter(record => !record.read && !announced.current.has(record.id))
    for (const id of announced.current) if (!current.has(id)) announced.current.delete(id)
    for (const id of current) announced.current.add(id)
    if (fresh.length > 0 && !open) setArrivalQueue(queue => [...queue, ...fresh])
  }, [notifications, open])
  useEffect(() => {
    if (arrivalBubble !== null || arrivalQueue.length === 0) return
    const [next, ...rest] = arrivalQueue
    arrivalShownAt.current = Date.now()
    setArrivalQueue(rest)
    setArrivalBubble(next)
  }, [arrivalBubble, arrivalQueue])
  useEffect(() => {
    if (arrivalBubble === null || arrivalQueue.length === 0) return
    const wait = bubbleCooldownRemaining(arrivalShownAt.current)
    const timer = setTimeout(() => {
      const [next, ...rest] = arrivalQueue
      arrivalShownAt.current = Date.now()
      setArrivalQueue(rest)
      setArrivalBubble(next)
    }, wait)
    return () => clearTimeout(timer)
  }, [arrivalBubble, arrivalQueue])
  useEffect(() => {
    if (arrivalBubble === null) return
    const timer = setTimeout(() => {
      setArrivalBubble(current => current?.id === arrivalBubble.id ? null : current)
    }, NOTIFICATION_BUBBLE_LIFETIME_MS)
    return () => clearTimeout(timer)
  }, [arrivalBubble])
  useEffect(() => {
    const present = new Set(notifications.map(record => record.id))
    setArrivalQueue(queue => queue.every(record => present.has(record.id)) ? queue : queue.filter(record => present.has(record.id)))
    if (arrivalBubble !== null && !present.has(arrivalBubble.id)) setArrivalBubble(null)
  }, [notifications, arrivalBubble])
  const onBellClick = () => {
    if (hasNotifications) {
      setArrivalBubble(null)
      setArrivalQueue([])
      setOpen(value => !value)
    } else setEmptyPulse(value => value + 1)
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
    {arrivalBubble !== null && !open && bellRef.current && <ArrivalBubble key={arrivalBubble.id}
      anchor={bellRef.current} record={arrivalBubble} t={t}
      onOpen={() => { setArrivalBubble(null); setArrivalQueue([]); if (hasNotifications) setOpen(true) }} />}
    {showEmpty && bellRef.current && <EmptyBubble key={emptyPulse} anchor={bellRef.current} text={t('empty')} />}
  </div>
}
