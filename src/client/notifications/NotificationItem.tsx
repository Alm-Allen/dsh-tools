import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconDownloadOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { BellIcon } from './BellIcon.tsx'
import type { NotificationRecord } from './center.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const itemStyle: React.CSSProperties = {
  alignItems: 'flex-start', background: 'transparent', border: '0.5px solid var(--dsw-alias-border-l1)',
  borderRadius: 'var(--dsw-radius-md)', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)',
  display: 'flex', fontFamily: 'inherit', fontSize: 13, gap: 10, lineHeight: '18px',
  padding: '10px', textAlign: 'start', width: '100%',
}
const itemIconStyle: React.CSSProperties = {
  alignItems: 'center', background: 'var(--dsw-alias-bg-skeleton)', borderRadius: 'var(--dsw-radius-md)',
  color: 'var(--dsw-alias-label-secondary)', display: 'inline-flex', flex: 'none', height: 30, justifyContent: 'center', width: 30,
}
const itemTextStyle: React.CSSProperties = { display: 'flex', flex: 1, flexDirection: 'column', gap: 2, minWidth: 0 }
const itemHeadingStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', gap: 8, justifyContent: 'space-between' }
const itemTitleStyle: React.CSSProperties = { fontWeight: 600 }
const itemTimeStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', flex: 'none', fontSize: 11 }
const itemMessageStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' }

function formatNotificationTime(value: number): string {
  const date = new Date(value)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

interface NotificationItemProps {
  readonly record: NotificationRecord
  readonly index: number
  readonly onActivate: (record: NotificationRecord) => void
}

export function NotificationItem({ record, index, onActivate }: NotificationItemProps): React.JSX.Element {
  const button = useRef<HTMLButtonElement>(null)
  const initialIndex = useRef(index)
  const [hovered, setHovered] = useState(false)
  const [pressed, setPressed] = useState(false)
  const actionable = record.action !== undefined

  useClientLayoutEffect(() => {
    const card = button.current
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
  return <button type="button" role="menuitem" data-notification-id={record.id} ref={button} disabled={!actionable}
    style={{
      ...itemStyle,
      cursor: actionable ? 'pointer' : 'default',
      ...(actionable && hovered ? { background: 'var(--dsw-alias-interactive-bg-hover)' } : {}),
      scale: pressed ? '.975' : '1',
      transition: pressed ? 'scale 85ms ease-out' : 'scale 240ms cubic-bezier(.2,1,.4,1)',
    }}
    onClick={() => onActivate(record)}
    onPointerDown={event => { if (event.button === 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches) setPressed(true) }}
    onPointerUp={release} onPointerCancel={release} onPointerLeave={release} onBlur={release}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
    <span style={itemIconStyle} aria-hidden="true">
      {record.source === 'plugin-update' ? <IconDownloadOutlineRegular size={16} /> : <BellIcon size={16} />}
    </span>
    <span style={itemTextStyle}>
      <span style={itemHeadingStyle}><span style={itemTitleStyle}>{record.title}</span><span style={itemTimeStyle}>{formatNotificationTime(record.createdAt)}</span></span>
      <span style={itemMessageStyle}>{record.message}</span>
    </span>
  </button>
}
