import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconCheckOutlineRegular, IconCloseOutlineRegular, Input, Menu, Toast, Tooltip, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives'
import { observeUnreadCards } from './read-visibility.ts'
import { isPendingUpdateNotification, isPinnedNotificationRecord, type NotificationCenter, type NotificationRecord } from './center.ts'
import { DesktopUpdateProgress } from './DesktopUpdateProgress.tsx'
import { BellIcon } from './BellIcon.tsx'
import { NotificationItem } from './NotificationItem.tsx'
import { MemoryMaintenanceNotifications } from './MemoryMaintenanceNotifications.tsx'
import { createMemoryMaintenanceController, startMemoryMaintenanceVisibleRefresh, type MemoryMaintenanceController } from './memory-maintenance-notifications.ts'
import { desktopUpdateBubbleAction } from './desktop-updates.ts'
import type { NotificationLocaleKey } from './locales.ts'
import { questionReplyDraft, toggleQuestionOption, type QuestionReplyDraft } from './question-replies.ts'
import { isMemoryProjectRegistrationQuestion, memoryProjectRegistrationReply } from './memory-registration.ts'
import { notificationActionButtonStyle, notificationBodyTextStyle, notificationMetaTextStyle, notificationMessageTextStyle, notificationPrimaryButtonProps, notificationSecondaryButtonProps, notificationTitleTextStyle } from './notification-styles.ts'
import { pluginRestartReasonKey } from './notification-restart.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface NotificationBellProps {
  readonly wide: boolean
  readonly center: NotificationCenter
  readonly openBundle: (packageName: string) => void
  readonly openSession: (id: string) => boolean | void
  readonly updatePlugin: (record: NotificationRecord, onBubbleUpdated?: (message: string) => void) => Promise<void>
  readonly openDesktopUpdate?: () => void
  readonly answerQuestion?: (record: NotificationRecord, reply: string | readonly QuestionReplyDraft[]) => Promise<void>
  readonly cancelQuestion?: (record: NotificationRecord) => Promise<void>
  readonly memoryMaintenance?: MemoryMaintenanceController
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

export const NOTIFICATION_BELL_FOOTER_SEAT_SIZE = 36
// 宽侧栏只占 footer action 行的 36×36 座位，让其他插件按 footer-lane 容量契约把入口排在左侧；负下边距抵回座位高度，按钮仍按账号按钮测量位置绝对叠放
const footerRootStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', flex: 'none', height: NOTIFICATION_BELL_FOOTER_SEAT_SIZE, justifyContent: 'center', marginBottom: -NOTIFICATION_BELL_FOOTER_SEAT_SIZE, marginLeft: 'auto', pointerEvents: 'none', position: 'relative', width: NOTIFICATION_BELL_FOOTER_SEAT_SIZE, zIndex: 1 }
const railRootStyle: React.CSSProperties = { display: 'flex', justifyContent: 'center' }
const cornerRootStyle: React.CSSProperties = { bottom: 12, left: 12, position: 'fixed', zIndex: 30 }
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
  maxHeight: 'min(680px, calc(100dvh - 96px))',
}
const headerStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', flex: 'none', flexWrap: 'wrap', justifyContent: 'space-between', padding: '2px 6px 4px' }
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
const bubbleTailWidth = 20
const bubbleTailTipRatio = 17 / 20
export const NOTIFICATION_BUBBLE_FONT_SIZE = 14
const bubbleTextStyle: React.CSSProperties = { boxSizing: 'border-box', ...notificationBodyTextStyle, fontSize: NOTIFICATION_BUBBLE_FONT_SIZE }
export const NOTIFICATION_BUBBLE_LIFETIME_MS = 5500
export const NOTIFICATION_BUBBLE_COOLDOWN_MS = 1500
export const NOTIFICATION_BUBBLE_TAIL_SELECTOR = '[data-notification-bubble-tail]'
const bubbleTitleStyle: React.CSSProperties = { display: 'block', ...notificationTitleTextStyle, overflowWrap: 'anywhere', paddingRight: 18 }
const bubbleMessageStyle: React.CSSProperties = { display: 'block', ...notificationMessageTextStyle }
const bubbleMetaStyle: React.CSSProperties = { display: 'block', ...notificationMetaTextStyle }
const bubbleQuestionStyle: React.CSSProperties = { display: 'block', ...notificationTitleTextStyle, marginTop: 6, overflowWrap: 'anywhere', paddingRight: 18 }
const bubbleOptionListStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2, marginTop: 8, width: '100%' }
const bubbleOptionButtonStyle: React.CSSProperties = { alignItems: 'flex-start', display: 'flex', gap: 8, height: 'auto', justifyContent: 'flex-start', padding: '8px 8px', textAlign: 'start', whiteSpace: 'normal', width: '100%' }
const bubbleOptionButtonSelectedStyle: React.CSSProperties = { background: 'var(--dsw-alias-interactive-bg-hover)', boxShadow: 'inset 0 0 0 0.5px var(--dsw-alias-border-l2)' }
const bubbleOptionMarkerStyle: React.CSSProperties = { alignItems: 'center', background: 'var(--dsw-alias-bg-module-platform)', borderRadius: 'var(--dsw-radius-xs)', color: 'var(--dsw-alias-label-secondary)', display: 'flex', flex: '0 0 20px', fontSize: 12, fontWeight: 500, height: 20, justifyContent: 'center', lineHeight: '18px', marginTop: 2, width: 20 }
const bubbleOptionCheckboxStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', flex: '0 0 20px', height: 20, justifyContent: 'center', marginTop: 2, width: 20 }
const bubbleOptionCheckboxBoxStyle: React.CSSProperties = { alignItems: 'center', border: '0.5px solid var(--dsw-alias-border-l4)', borderRadius: 'var(--dsw-radius-xs)', display: 'flex', height: 14, justifyContent: 'center', width: 14 }
const bubbleOptionCheckboxCheckedStyle: React.CSSProperties = { background: 'var(--dsw-alias-label-primary)', borderColor: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-label-primary-foreground)' }
const bubbleOptionCopyStyle: React.CSSProperties = { display: 'flex', flex: '1 1 auto', flexDirection: 'column', minWidth: 0 }
const bubbleOptionLabelStyle: React.CSSProperties = { fontSize: 14, fontWeight: 500, lineHeight: '24px', overflowWrap: 'anywhere' }
const bubbleOptionDescriptionStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', display: 'block', fontSize: 13, lineHeight: '20px', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const bubbleErrorStyle: React.CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', display: 'block', fontSize: 12, lineHeight: '18px' }
const bubbleUpdateRowStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', gap: 12, width: '100%' }
const bubbleUpdateMessageStyle: React.CSSProperties = { ...bubbleMessageStyle, flex: '1 1 auto', minWidth: 0 }
const bubbleUpdateActionStyle: React.CSSProperties = { display: 'flex', flex: 'none' }
const bubbleReplyFormStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', gap: 6, marginTop: 8, width: '100%' }
const bubbleReplyInputWrapStyle: React.CSSProperties = { display: 'grid', flex: '1 1 0%', minWidth: 0 }
const bubbleReplyButtonStyle: React.CSSProperties = { flex: 'none' }
const bubbleCloseStyle: React.CSSProperties = {
  alignItems: 'center', background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)', color: 'var(--dsw-alias-label-tertiary)',
  cursor: 'pointer', display: 'flex', height: 22, justifyContent: 'center', padding: 0, position: 'absolute', right: 8, top: 6,
  transition: 'background-color 120ms ease, color 120ms ease', width: 22,
}
const bubbleCloseHoverStyle: React.CSSProperties = { background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-primary)' }

export function newestUnannouncedNotification(
  notifications: readonly NotificationRecord[],
  announced: ReadonlySet<string>,
): NotificationRecord | undefined {
  return notifications.find(record => !record.read
    && !isArrivalBubbleSuppressed(record) && !announced.has(record.id))
}

export function bubbleCooldownRemaining(shownAt: number, now = Date.now()): number {
  return Math.min(NOTIFICATION_BUBBLE_COOLDOWN_MS, Math.max(0, shownAt + NOTIFICATION_BUBBLE_COOLDOWN_MS - now))
}

export function bubbleFrameLeft(centerX: number, bubbleWidth: number, viewportWidth: number, maxRight = viewportWidth - 8): number {
  return Math.max(8, Math.min(centerX - bubbleWidth / 2, viewportWidth - bubbleWidth - 8, maxRight - bubbleWidth))
}

export function bubbleMaxWidthForSidebar(sidebarWidth: number, viewportWidth: number, sidebarRight = sidebarWidth): number {
  return Math.max(8, Math.min(sidebarWidth * 1.2, sidebarRight * 1.3 - 8, viewportWidth - 16))
}

export function bubbleTailPlacement(centerX: number, bubbleLeft: number, bubbleWidth: number, tailWidth: number): { left: number; mirrored: boolean } {
  const centerOffset = centerX - bubbleLeft
  const mirrored = centerOffset < bubbleWidth / 2
  const tipOffset = tailWidth * (mirrored ? 1 - bubbleTailTipRatio : bubbleTailTipRatio)
  const left = centerOffset - tipOffset
  return { left: Math.max(4, Math.min(left, bubbleWidth - tailWidth - 4)), mirrored }
}

export function notificationBellPinsToCorner(wide: boolean, platform: string | undefined, windowsTitlebar: boolean): boolean {
  return !wide && (windowsTitlebar || platform === 'darwin')
}

export function notificationBellWidePlacement(
  rootRect: { top: number; right: number },
  accountRect: { top: number; right: number; height: number },
): { top: number; right: number } {
  return {
    top: Math.round(accountRect.top + (accountRect.height - 30) / 2 - rootRect.top),
    right: Math.round(Math.max(4, rootRect.right - accountRect.right + 4)),
  }
}

function sidebarRectForAnchor(anchor: HTMLElement): DOMRect | undefined {
  let element: HTMLElement | null = anchor.parentElement
  while (element !== null) {
    // 侧栏根节点由 AppFrame 写入内联 px 宽度；100% 的占位容器和铃铛自己的固定尺寸座位不是侧栏本身
    const isNotificationBellSeat = typeof element.hasAttribute === 'function' && element.hasAttribute('data-plugin-notification-bell')
    if (!isNotificationBellSeat && element.style.width.endsWith('px')) return element.getBoundingClientRect()
    element = element.parentElement
  }
  return undefined
}

export function sidebarWidthForAnchor(anchor: HTMLElement): number {
  return sidebarRectForAnchor(anchor)?.width ?? 0
}

export function sidebarRightForAnchor(anchor: HTMLElement): number {
  return sidebarRectForAnchor(anchor)?.right ?? 0
}

export function isPersistentNotificationBubble(record: NotificationRecord): boolean {
  return record.bubble?.persistent === true
}

export function isQuestionNotificationBubble(record: NotificationRecord): boolean {
  return record.bubble?.question !== undefined
}

export function notificationBubbleShowsClose(record: NotificationRecord): boolean {
  return isPersistentNotificationBubble(record) || isQuestionNotificationBubble(record)
}

export function isArrivalBubbleSuppressed(record: NotificationRecord): boolean {
  return !isPinnedNotificationRecord(record) && record.bubbleDismissed === true
}

export function nextBubbleQueue(
  queue: string[], notifications: readonly NotificationRecord[], fresh: readonly NotificationRecord[],
  open: boolean, active: boolean,
): string[] {
  const eligible = new Map<string, NotificationRecord>()
  for (const record of notifications) {
    if (record.read || isArrivalBubbleSuppressed(record)) continue
    if (open && !isQuestionNotificationBubble(record) && !isPinnedNotificationRecord(record)) continue
    eligible.set(record.id, record)
  }
  const next = new Set(queue.filter(id => eligible.has(id)))
  for (const record of fresh) {
    if (open && !isQuestionNotificationBubble(record)) continue
    if (eligible.has(record.id)) next.add(record.id)
  }
  const ids = [...next]
  // 常驻更新不能挡住后续会话提醒，也不能在用户操作按钮时换掉气泡
  const current = eligible.get(ids[0])
  if (!active && current && isPendingUpdateNotification(current)) {
    const index = ids.findIndex(id => eligible.get(id)?.action?.type === 'open-session')
    if (index > 0) ids.unshift(...ids.splice(index, 1))
  }
  return ids.length === queue.length && ids.every((id, index) => id === queue[index]) ? queue : ids
}

export function notificationNeedsAttention(record: NotificationRecord): boolean {
  return !record.read || isPendingUpdateNotification(record)
}

export function notificationBubbleTimeout(record: NotificationRecord, active: boolean): number | undefined {
  if (active || isPersistentNotificationBubble(record) || isQuestionNotificationBubble(record)) return undefined
  return NOTIFICATION_BUBBLE_LIFETIME_MS
}

export function initiallyAnnouncedNotificationIds(notifications: readonly NotificationRecord[]): Set<string> {
  const ids = new Set<string>()
  for (const record of notifications) {
    if (record.bubble?.persistent === true && !record.read && !isArrivalBubbleSuppressed(record)) continue
    ids.add(record.id)
  }
  return ids
}

function positionBubbleAbove(bubble: HTMLElement, anchor: HTMLButtonElement): void {
  const anchorRect = anchor.getBoundingClientRect()
  const bubbleRect = bubble.getBoundingClientRect()
  const centerX = anchorRect.left + anchorRect.width / 2
  const width = Math.max(bubbleRect.width, bubble.scrollWidth)
  const sidebarRight = sidebarRightForAnchor(anchor)
  const left = bubbleFrameLeft(centerX, width, window.innerWidth, sidebarRight > 0 ? sidebarRight * 1.3 : undefined)
  bubble.style.left = `${left}px`
  bubble.style.top = `${anchorRect.top - bubbleRect.height - 10}px`
  // 关闭按钮也渲染 svg，只能按专用标记找气泡尾巴，否则会把叉号当成尾巴测量
  const tail = bubble.querySelector<SVGElement>(NOTIFICATION_BUBBLE_TAIL_SELECTOR)
  if (tail === null) return
  // 气泡受视口夹住时不能靠移动整个气泡对尾巴，改在气泡内部单独把尾巴的尖端移到铃铛中心
  const tailWidth = tail.getBoundingClientRect().width || bubbleTailWidth
  const placement = bubbleTailPlacement(centerX, left, width, tailWidth)
  tail.style.right = 'auto'
  // 铃铛在气泡左半边时尾巴朝左，否则圆角会遮掉尾巴根部和气泡连接的部分
  tail.style.transform = placement.mirrored ? 'scaleX(-1)' : ''
  tail.style.left = `${placement.left}px`
}

function followBubbleAnchor(anchor: HTMLButtonElement, position: () => void): () => void {
  window.addEventListener('resize', position)
  const observer = new ResizeObserver(position)
  for (let element: HTMLElement | null = anchor; element !== null; element = element.parentElement) observer.observe(element)
  return () => {
    observer.disconnect()
    window.removeEventListener('resize', position)
  }
}

function EmptyBubble({ anchor, text, maxWidth }: { anchor: HTMLButtonElement; text: string; maxWidth?: number }): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => positionBubbleAbove(el, anchor)
    position()
    return followBubbleAnchor(anchor, position)
  }, [anchor, text, maxWidth])
  return createPortal(<div ref={bubble} aria-hidden="true" data-notification-empty-bubble=""
    style={{ position: 'fixed', width: 'max-content', maxWidth: maxWidth ?? 'calc(100vw + 8px)', zIndex: 1100, pointerEvents: 'none' }}>
    <UserMessageBubble style={{ position: 'relative', ...bubbleTextStyle }}>
      {text}
      <svg data-notification-bubble-tail="" aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

interface ArrivalBubbleProps {
  readonly anchor: HTMLButtonElement
  readonly record: NotificationRecord
  readonly onOpen: () => void
  readonly onClose: () => void
  readonly onActivityChange: (active: boolean) => void
  readonly updatePlugin: (record: NotificationRecord) => Promise<void>
  readonly openDesktopUpdate?: () => void
  readonly answerQuestion?: (record: NotificationRecord, reply: string | readonly QuestionReplyDraft[]) => Promise<void>
  readonly cancelQuestion?: (record: NotificationRecord) => Promise<void>
  readonly maxWidth?: number
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

export function ArrivalBubble({ anchor, record, onOpen, onClose, onActivityChange, updatePlugin, openDesktopUpdate, answerQuestion, cancelQuestion, maxWidth, t }: ArrivalBubbleProps): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  const question = record.bubble?.question
  const firstQuestion = question?.questions[0]
  const memoryRegistration = isMemoryProjectRegistrationQuestion(firstQuestion)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [closeHovered, setCloseHovered] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [replying, setReplying] = useState(false)
  const [reply, setReply] = useState(firstQuestion?.draft ?? '')
  const [selectedOptions, setSelectedOptions] = useState<readonly string[]>([])
  const [replyFailed, setReplyFailed] = useState(false)
  const questionOptions = firstQuestion?.options ?? []
  const pluginUpdate = record.action?.type === 'open-plugin' && record.action.update !== undefined ? record.action : undefined
  const pluginRestart = record.action?.type === 'open-plugin' ? record.action.restart : undefined
  const desktopPhase = record.action?.type === 'desktop-update' ? record.action.phase : undefined
  const desktopActionLabel = desktopPhase === undefined ? undefined : desktopUpdateBubbleAction(desktopPhase, t)
  const hasRichContent = question !== undefined || pluginUpdate !== undefined || pluginRestart !== undefined || desktopPhase !== undefined
  const sessionLink = record.action?.type === 'open-session'
  const hint = sessionLink ? t('openSession') : record.action === undefined ? undefined : t('notificationBubbleHint')
  const showClose = notificationBubbleShowsClose(record)
  const clickable = !hasRichContent && record.action !== undefined
  // 后台记忆维护的标题只是分类名，直接显示状态即可
  const summaryText = record.source === 'memory-upgrade'
    ? record.message
    : t('notificationBubbleSummary', { title: record.title, message: record.message })
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => positionBubbleAbove(el, anchor)
    position()
    return followBubbleAnchor(anchor, position)
  }, [anchor, record, maxWidth, replyFailed, updating])
  useEffect(() => { onActivityChange(hovered || focused || updating) }, [hovered, focused, updating, onActivityChange])
  useEffect(() => () => { onActivityChange(false) }, [onActivityChange])
  const submitQuestionReply = async (): Promise<void> => {
    if (replying || answerQuestion === undefined || question === undefined || firstQuestion === undefined) return
    if (reply.trim() === '' && selectedOptions.length === 0) return
    setReplying(true)
    setReplyFailed(false)
    try {
      const answers = memoryRegistration
        ? memoryProjectRegistrationReply(firstQuestion, selectedOptions)
        : question.questions.map((item, index) => index === 0
          ? questionReplyDraft(firstQuestion, selectedOptions, reply)
          : { selected: [] })
      await answerQuestion(record, answers)
      onClose()
    } catch {
      setReplyFailed(true)
    } finally {
      setReplying(false)
    }
  }
  const cancelQuestionReply = async (): Promise<void> => {
    if (replying || cancelQuestion === undefined) return
    setReplying(true)
    setReplyFailed(false)
    try {
      await cancelQuestion(record)
      onClose()
    } catch {
      setReplyFailed(true)
    } finally {
      setReplying(false)
    }
  }
  return createPortal(<div ref={bubble} role={hasRichContent ? 'dialog' : clickable ? 'button' : undefined} tabIndex={hasRichContent ? -1 : clickable ? 0 : undefined} data-notification-arrival-bubble=""
    aria-label={hasRichContent ? record.title : [summaryText, hint].filter(Boolean).join(' ')}
    aria-haspopup={clickable && !sessionLink ? 'menu' : undefined} onClick={clickable ? onOpen : undefined}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
    }}
    onKeyDown={event => {
      if (!clickable) return
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      onOpen()
    }}
    style={{
      background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-xl)', color: 'inherit', cursor: clickable ? 'pointer' : 'default',
      font: 'inherit', padding: 0, pointerEvents: 'auto', position: 'fixed', textAlign: 'start',
      width: 'max-content', maxWidth: maxWidth ?? 'min(560px, calc(100vw - 16px))', zIndex: 1100,
    }}>
    <UserMessageBubble style={{ position: 'relative', ...bubbleTextStyle }}>
      {showClose && <button type="button" aria-label={t('notificationBubbleClose')} data-notification-bubble-close=""
        onClick={event => {
          event.stopPropagation()
          if (memoryRegistration) void cancelQuestionReply()
          else onClose()
        }} onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}
        onPointerEnter={() => setCloseHovered(true)} onPointerLeave={() => setCloseHovered(false)}
        onFocus={() => setCloseHovered(true)} onBlur={() => setCloseHovered(false)}
        style={{ ...bubbleCloseStyle, ...(closeHovered ? bubbleCloseHoverStyle : {}) }}><IconCloseOutlineRegular size={14} /></button>}
      {!hasRichContent && <>
        <span style={{ display: 'block', overflowWrap: 'anywhere', paddingRight: 18 }}>
          {summaryText}
        </span>
        {hint !== undefined && <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'block', paddingRight: 18 }}>
          {hint}
        </span>}
      </>}
      {hasRichContent && question === undefined && <>
        <span style={bubbleTitleStyle}>{record.title}</span>
        <div style={bubbleUpdateRowStyle} data-notification-update-bubble-row="">
          <span style={bubbleUpdateMessageStyle}>{record.message}<DesktopUpdateProgress record={record} />
            {pluginRestart !== undefined && <span data-notification-restart-reason="" style={{ display: 'block', ...notificationMetaTextStyle }}>{t(pluginRestartReasonKey(pluginRestart.reason))}</span>}
          </span>
        {pluginUpdate !== undefined && <div style={bubbleUpdateActionStyle}>
          <Button {...notificationPrimaryButtonProps} disabled={updating} onClick={event => {
            event.stopPropagation()
            if (updating) return
            setUpdating(true)
            void updatePlugin(record).finally(() => setUpdating(false))
          }}>{t(updating ? 'updating' : 'update')}</Button>
        </div>}
        {desktopActionLabel !== undefined && openDesktopUpdate !== undefined && <div style={bubbleUpdateActionStyle}>
          <Button {...notificationPrimaryButtonProps} onClick={event => { event.stopPropagation(); openDesktopUpdate() }}>
            {desktopActionLabel}
          </Button>
        </div>}
        </div>
      </>}
      {question !== undefined && firstQuestion !== undefined && <>
        <div style={{ ...bubbleUpdateRowStyle, paddingRight: 20, boxSizing: 'border-box' }}>
          <span style={{ ...bubbleMetaStyle, flex: 1, overflowWrap: 'anywhere' }}>{memoryRegistration ? t('memoryRegistrationTitle') : t('questionBubbleOrigin', { name: record.message })}</span>
          {sessionLink && <Button {...notificationSecondaryButtonProps} disabled={replying} onClick={onOpen}>{hint}</Button>}
        </div>
        {firstQuestion.header !== undefined && <span style={{ ...bubbleMetaStyle, overflowWrap: 'anywhere' }}>{firstQuestion.header}</span>}
        <span style={bubbleQuestionStyle}>{memoryRegistration ? t('memoryRegistrationQuestion') : firstQuestion.question}</span>
        {(memoryRegistration || firstQuestion.detail !== undefined) && <span style={bubbleMessageStyle}>{memoryRegistration ? t('memoryRegistrationDetail') : firstQuestion.detail}</span>}
        {questionOptions.length > 0 && <div role="group" aria-label={t('questionBubbleOptions')} style={bubbleOptionListStyle}>
          {questionOptions.map((option, optionIndex) => {
            const selected = selectedOptions.includes(option.label)
            const optionMarker = firstQuestion.multiSelect === true
              ? <span aria-hidden="true" data-question-option-marker="checkbox" style={bubbleOptionCheckboxStyle}>
                <span style={{ ...bubbleOptionCheckboxBoxStyle, ...(selected ? bubbleOptionCheckboxCheckedStyle : {}) }}>{selected && <IconCheckOutlineRegular size={12} />}</span>
              </span>
              : <span aria-hidden="true" data-question-option-marker="number" style={bubbleOptionMarkerStyle}>{optionIndex + 1}</span>
            const optionButton = <Button key={option.label} size="sm" variant="outline"
              aria-pressed={selected} data-question-option={option.label} style={{ ...notificationActionButtonStyle, ...bubbleOptionButtonStyle, ...(selected ? bubbleOptionButtonSelectedStyle : {}) }}
              onClick={event => {
                event.stopPropagation()
                setReplyFailed(false)
                setSelectedOptions(current => toggleQuestionOption(firstQuestion, current, option.label))
                if (firstQuestion.multiSelect !== true && firstQuestion.draft === undefined) setReply('')
              }}>
              {optionMarker}
              <span style={bubbleOptionCopyStyle}>
                <span style={bubbleOptionLabelStyle}>{option.label}</span>
                {option.description !== undefined && <span data-question-option-description="" style={bubbleOptionDescriptionStyle}>{option.description}</span>}
              </span>
            </Button>
            return option.description === undefined ? optionButton : <Tooltip key={option.label} label={option.description} side="left" delayMs={300}>{optionButton}</Tooltip>
          })}
        </div>}
        {!memoryRegistration && question.questions.length > 1 && <span style={bubbleMetaStyle}>
          {t('questionBubbleMore', { count: String(question.questions.length - 1) })}
        </span>}
        {memoryRegistration ? <div style={bubbleReplyFormStyle} onClick={event => event.stopPropagation()}>
          {selectedOptions.length === 0 && <span style={bubbleMetaStyle}>{t('memoryRegistrationSelectAtLeastOne')}</span>}
          <Button {...notificationSecondaryButtonProps} disabled={replying} onClick={event => { event.stopPropagation(); void cancelQuestionReply() }}>
            {t('memoryRegistrationCancel')}
          </Button>
          <Button {...notificationPrimaryButtonProps} style={{ ...notificationPrimaryButtonProps.style, ...bubbleReplyButtonStyle }} disabled={replying || selectedOptions.length === 0} onClick={event => { event.stopPropagation(); void submitQuestionReply() }}>
            {t(replying ? 'memoryRegistrationSubmitting' : 'memoryRegistrationConfirm')}
          </Button>
        </div> : <form style={bubbleReplyFormStyle} onSubmit={event => { event.preventDefault(); void submitQuestionReply() }} onClick={event => event.stopPropagation()}>
          <span data-question-reply-input="" style={bubbleReplyInputWrapStyle}>
            <Input value={reply} onChange={event => {
              const value = event.target.value
              setReply(value)
              if (firstQuestion.multiSelect !== true && value.trim() !== '') setSelectedOptions([])
            }} disabled={replying}
              placeholder={t('questionBubblePlaceholder')} aria-label={t('questionBubblePlaceholder')} />
          </span>
          <Button {...notificationPrimaryButtonProps} type="submit" style={{ ...notificationPrimaryButtonProps.style, ...bubbleReplyButtonStyle }} disabled={replying || (reply.trim() === '' && selectedOptions.length === 0)}>
            {t(replying ? 'questionBubbleSending' : 'questionBubbleSend')}
          </Button>
        </form>}
        {replyFailed && <span role="alert" style={bubbleErrorStyle}>{t(memoryRegistration ? 'memoryRegistrationFailed' : 'questionBubbleFailed')}</span>}
      </>}
      <svg data-notification-bubble-tail="" aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

export const MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID = 'dsh-tools:memory-upgrade-maintenance'
export const MEMORY_UPGRADE_MAINTENANCE_COMPLETED_NOTICE_ID = 'dsh-tools:memory-upgrade-maintenance-completed'

export function memoryUpgradeNoticeTransition(
  wasMaintaining: boolean, maintaining: boolean, loaded: boolean, questionCount: number,
): { readonly wasMaintaining: boolean; readonly notice: 'maintaining' | 'completed' | undefined } {
  if (maintaining) return { wasMaintaining: true, notice: 'maintaining' }
  if (wasMaintaining && loaded && questionCount === 0) return { wasMaintaining: false, notice: 'completed' }
  return { wasMaintaining, notice: undefined }
}

export function NotificationBell({ wide, center, openBundle, openSession, updatePlugin, openDesktopUpdate, answerQuestion, cancelQuestion, memoryMaintenance, t }: NotificationBellProps): React.JSX.Element | null {
  const notifications = useSyncExternalStore(center.subscribe, center.getSnapshot, center.getSnapshot)
  const bubbleNotifications = useSyncExternalStore(center.subscribe, center.getBubbleSnapshot, center.getBubbleSnapshot)
  const allNotifications = useMemo(() => [...notifications, ...bubbleNotifications].sort((left, right) => right.createdAt - left.createdAt), [notifications, bubbleNotifications])
  const [defaultMemoryMaintenance] = useState(() => createMemoryMaintenanceController())
  const activeMemoryMaintenance = memoryMaintenance ?? defaultMemoryMaintenance
  const memoryMaintenanceState = useSyncExternalStore(activeMemoryMaintenance.subscribe, activeMemoryMaintenance.getSnapshot, activeMemoryMaintenance.getSnapshot)
  const memoryMaintenanceLoading = !memoryMaintenanceState.loaded && memoryMaintenanceState.loading
  const memoryMaintenanceActive = memoryMaintenanceState.maintaining || memoryMaintenanceState.subprojectMaintaining
  const memoryMaintenanceMessage = memoryMaintenanceState.subprojectMaintaining ? t('memorySubprojectMaintaining') : t('memoryUpgradeMaintaining')
  const memoryUpgradeWasMaintaining = useRef(false)
  useEffect(() => {
    const transition = memoryUpgradeNoticeTransition(
      memoryUpgradeWasMaintaining.current, memoryMaintenanceActive,
      memoryMaintenanceState.loaded, memoryMaintenanceState.questions.length,
    )
    memoryUpgradeWasMaintaining.current = transition.wasMaintaining
    if (transition.notice === 'maintaining') {
      center.dismiss(MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID)
      center.publishBubble({
        id: MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID, source: 'memory-upgrade', title: t('memoryMaintenanceTitle'),
        message: memoryMaintenanceMessage, bubble: { persistent: true },
      })
      return
    }
    center.dismiss(MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID)
    if (transition.notice === 'completed') {
      center.publishBubble({
        id: MEMORY_UPGRADE_MAINTENANCE_COMPLETED_NOTICE_ID, source: 'memory-upgrade', title: t('memoryMaintenanceTitle'),
        message: t('memoryUpgradeCompleted'), transient: true,
      })
    }
  }, [center, memoryMaintenanceActive, memoryMaintenanceState.subprojectMaintaining, memoryMaintenanceState.loaded, memoryMaintenanceState.questions.length, t])
  const memoryMaintenanceAttentionCount = memoryMaintenanceState.questions
    .filter(question => !memoryMaintenanceState.deferredIds.includes(question.id)).length
  const [open, setOpen] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  const [emptyPulse, setEmptyPulse] = useState(0)
  const [arrivalQueue, setArrivalQueue] = useState<string[]>([])
  const [bubbleActive, setBubbleActive] = useState(false)
  const [stream, setStream] = useState<HTMLDivElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [bubbleWidthLimit, setBubbleWidthLimit] = useState<number | null>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ top: 12, right: 6 })
  const arrivalBubble = allNotifications.find(record => record.id === arrivalQueue[0]) ?? null
  const onClose = useCallback(() => { setOpen(false) }, [])
  const goToSession = useCallback((id: string): boolean => {
    try {
      if (openSession(id) !== false) return true
    } catch { /* 会话可能在通知展示期间被移除 */ }
    setFeedback(t('openSessionFailed'))
    return false
  }, [openSession, t])
  const onActivate = useCallback((record: NotificationRecord): void => {
    const action = record.action
    if (!action) return
    setOpen(false)
    if (action.type === 'open-session') goToSession(action.sessionId)
    else if (action.type === 'open-plugin') openBundle(action.packageName)
    else openDesktopUpdate?.()
  }, [openBundle, goToSession, openDesktopUpdate])
  const hasNotifications = notifications.length > 0 || bubbleNotifications.some(record => !isQuestionNotificationBubble(record))
    || memoryMaintenanceState.questions.length > 0 || memoryMaintenanceState.loadError !== null || memoryMaintenanceLoading
  const unread = allNotifications.filter(record => !isQuestionNotificationBubble(record) && notificationNeedsAttention(record))
  const attentionCount = unread.length + memoryMaintenanceAttentionCount
  const announced = useRef(initiallyAnnouncedNotificationIds(notifications))
  const newestArrival = newestUnannouncedNotification(allNotifications, announced.current)
  const label = attentionCount ? t('bellWithNotifications', { count: String(attentionCount) }) : t('bell')
  const showEmpty = !hasNotifications && bubbleNotifications.length === 0 && emptyPulse > 0
  const announcement = showEmpty ? t('empty') : newestArrival
    ? t('notificationAnnouncement', { title: newestArrival.title, count: String(allNotifications.length) }) : ''
  useEffect(() => {
    if (open) center.archiveBubbles()
  }, [open, center, bubbleNotifications])
  useEffect(() => {
    const stop = activeMemoryMaintenance.start()
    const stopVisibleRefresh = startMemoryMaintenanceVisibleRefresh(activeMemoryMaintenance)
    return () => {
      stopVisibleRefresh()
      stop()
    }
  }, [activeMemoryMaintenance])
  useEffect(() => {
    if (open) void activeMemoryMaintenance.refresh()
  }, [open, activeMemoryMaintenance])
  useEffect(() => {
    const fresh = allNotifications.filter(record => !announced.current.has(record.id))
    announced.current = new Set(allNotifications.map(record => record.id))
    setArrivalQueue(queue => nextBubbleQueue(queue, allNotifications, fresh, open, bubbleActive))
  }, [allNotifications, open, bubbleActive])
  useEffect(() => {
    if (open || !arrivalBubble) return
    const timeout = notificationBubbleTimeout(arrivalBubble, bubbleActive)
    if (timeout === undefined) return
    const timer = setTimeout(() => {
      center.archiveBubbles(arrivalBubble.id)
      setArrivalQueue(queue => queue.filter(id => id !== arrivalBubble.id))
    }, timeout)
    return () => clearTimeout(timer)
  }, [open, arrivalBubble, bubbleActive, center])
  const onBubbleActivityChange = useCallback((active: boolean) => { setBubbleActive(active) }, [])
  const onBubbleClose = useCallback((record: NotificationRecord): void => {
    setArrivalQueue(queue => queue.filter(id => id !== record.id))
    setBubbleActive(false)
    if (isQuestionNotificationBubble(record)) {
      center.dismiss(record.id)
    } else if (record.bubble?.persistent && !isPinnedNotificationRecord(record)) center.replace({ ...record, bubbleDismissed: true })
  }, [center])
  const onBellClick = () => {
    if (hasNotifications) {
      center.archiveBubbles()
      setOpen(value => !value)
    } else if (bubbleNotifications.length === 0 && !memoryMaintenanceLoading) setEmptyPulse(value => value + 1)
  }
  useEffect(() => {
    if (!hasNotifications) setOpen(false)
    if (!emptyPulse) return
    if (hasNotifications) return setEmptyPulse(0)
    const timer = setTimeout(() => setEmptyPulse(0), 2000)
    return () => clearTimeout(timer)
  }, [hasNotifications, emptyPulse])
  // 下载进度会频繁刷新同一张卡片，不能每次都重置半秒的已读计时。
  const unreadCardIds = notifications.filter(record => !record.read).map(record => record.id).join('\0')
  useEffect(() => {
    if (open && stream && unreadCardIds) return observeUnreadCards(stream, center)
  }, [open, stream, center, unreadCardIds])

  const onClearAll = (): void => {
    center.clearAll()
    bellRef.current?.focus({ preventScroll: true })
  }

  useClientLayoutEffect(() => {
    const button = bellRef.current
    if (button === null) return
    const measureBubbleWidth = (): void => {
      const sidebarRect = sidebarRectForAnchor(button)
      const nextBubbleWidth = sidebarRect === undefined ? null
        : bubbleMaxWidthForSidebar(sidebarRect.width, window.innerWidth, sidebarRect.right)
      setBubbleWidthLimit(current => current === nextBubbleWidth ? current : nextBubbleWidth)
    }
    measureBubbleWidth()
    if (!wide) {
      window.addEventListener('resize', measureBubbleWidth)
      return () => window.removeEventListener('resize', measureBubbleWidth)
    }
    const root = button?.offsetParent as HTMLElement | null
    const settings = button?.ownerDocument.querySelector<HTMLElement>('[data-slot="sidebar.settings"]')
    const account = settings?.querySelector<HTMLButtonElement>('[data-slot="settings.launcher"] button')
    if (root === null || account === null || account === undefined) return
    const originalPaddingRight = account.style.paddingRight
    // 账号行的文字区要给叠在其右端的铃铛留出空间
    account.style.paddingRight = '32px'
    const measure = (): void => {
      const rootRect = root.getBoundingClientRect()
      const accountRect = account.getBoundingClientRect()
      const next = notificationBellWidePlacement(rootRect, accountRect)
      setPlacement(current => current.top === next.top && current.right === next.right ? current : next)
      measureBubbleWidth()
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
  const documentElement = typeof document === 'undefined' ? undefined : document.documentElement
  // 桌面端隐藏侧栏是零宽并把 footArea 整块隐藏，只能把铃铛 Portal 出来固定在窗口左下角
  const dockedToCorner = documentElement !== undefined
    && notificationBellPinsToCorner(wide, documentElement.dataset.platform, documentElement.hasAttribute('data-windows-titlebar'))
  const bell = <div style={dockedToCorner ? { ...railRootStyle, ...cornerRootStyle } : wide ? footerRootStyle : railRootStyle} data-plugin-notification-bell="">
    <span role="status" aria-live="polite" aria-atomic="true" style={liveStatusStyle}>{announcement}</span>
    <Menu open={open && hasNotifications} onClose={onClose} side="top" align="end" portal
      anchor={<Tooltip label={label} side="top" delayMs={300} portal disabled={showEmpty || open}>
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
          <BellIcon ringOn={allNotifications} emptyPulse={showEmpty ? emptyPulse : 0} />
          {attentionCount > 0 && <span style={dotStyle} data-plugin-notification-dot="" aria-hidden="true" />}
        </button>
      </Tooltip>}
    >
      {hasNotifications && <div style={panelStyle} data-plugin-notification-center="">
        <div style={headerStyle}>
          <span style={titleStyle}>{t('centerTitle')}</span>
          <span style={headerActionsStyle}>
            {notifications.length > 0 && <span style={countStyle}>{t('notificationCount', { count: String(notifications.length) })}</span>}
            {notifications.some(record => !isPinnedNotificationRecord(record)) && <button type="button" style={headerActionStyle} onClick={onClearAll}>
              {memoryMaintenanceState.questions.length > 0 ? t('clearHistory') : t('clearAll')}
            </button>}
          </span>
        </div>
        <MemoryMaintenanceNotifications controller={activeMemoryMaintenance} t={t} />
        {notifications.length > 0 && <div ref={setStream} style={streamStyle} role="group" aria-label={t('centerTitle')}>
          {notifications.map((record, index) => <NotificationItem key={record.id} record={record} index={index}
            markRead={center.markRead} onActivate={onActivate} updatePlugin={updatePlugin} openDesktopUpdate={openDesktopUpdate} t={t} />)}
        </div>}
      </div>}
    </Menu>
    {arrivalBubble !== null && !open && bellRef.current && <ArrivalBubble key={arrivalBubble.id}
      anchor={bellRef.current} record={arrivalBubble} maxWidth={bubbleWidthLimit ?? undefined} t={t}
      updatePlugin={record => updatePlugin(record, setFeedback)} openDesktopUpdate={openDesktopUpdate} answerQuestion={answerQuestion} cancelQuestion={cancelQuestion}
      onActivityChange={onBubbleActivityChange} onClose={() => onBubbleClose(arrivalBubble)}
      onOpen={() => {
        if (arrivalBubble.action?.type !== 'open-session') return onBellClick()
        if (goToSession(arrivalBubble.action.sessionId)) center.dismiss(arrivalBubble.id)
      }} />}
    {feedback && <Toast key={feedback} text={feedback} onDone={() => setFeedback(undefined)} />}
    {showEmpty && bellRef.current && <EmptyBubble key={emptyPulse} anchor={bellRef.current} text={t('empty')} maxWidth={bubbleWidthLimit ?? undefined} />}
  </div>
  return dockedToCorner ? createPortal(bell, document.body) : bell
}
