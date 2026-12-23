import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconCheckOutlineRegular, IconCloseOutlineRegular, Input, Menu, Tooltip, UserMessageBubble } from '@deepseek-ai/dsh-client-ui-primitives'
import { observeUnreadCards } from './read-visibility.ts'
import type { NotificationCenter, NotificationRecord } from './center.ts'
import { BellIcon } from './BellIcon.tsx'
import { NotificationItem } from './NotificationItem.tsx'
import { desktopUpdateBubbleAction } from './desktop-updates.ts'
import type { NotificationLocaleKey } from './locales.ts'
import { questionReplyDraft, toggleQuestionOption, type QuestionReplyDraft } from './question-replies.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export interface NotificationBellProps {
  readonly wide: boolean
  readonly center: NotificationCenter
  readonly openBundle: (packageName: string) => void
  readonly openSession: (id: string) => void
  readonly updatePlugin: (record: NotificationRecord) => Promise<void>
  readonly openDesktopUpdate?: () => void
  readonly answerQuestion?: (record: NotificationRecord, reply: string | readonly QuestionReplyDraft[]) => Promise<void>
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
export const NOTIFICATION_BUBBLE_LIFETIME_MS = 5500
export const NOTIFICATION_BUBBLE_COOLDOWN_MS = 1500
export const NOTIFICATION_BUBBLE_TAIL_SELECTOR = '[data-notification-bubble-tail]'
const bubbleTitleStyle: React.CSSProperties = { display: 'block', fontWeight: 600, overflowWrap: 'anywhere', paddingRight: 18 }
const bubbleMessageStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-secondary)', display: 'block', overflowWrap: 'anywhere' }
const bubbleMetaStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', display: 'block', fontSize: 12, lineHeight: '18px' }
const bubbleQuestionStyle: React.CSSProperties = { display: 'block', fontSize: 15, fontWeight: 600, marginTop: 6, overflowWrap: 'anywhere', paddingRight: 18 }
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

function sidebarRectForAnchor(anchor: HTMLElement): DOMRect | undefined {
  let element: HTMLElement | null = anchor.parentElement
  while (element !== null) {
    // 侧栏根节点由 AppFrame 写入内联 px 宽度；100% 的占位容器不是侧栏本身
    if (element.style.width.endsWith('px')) return element.getBoundingClientRect()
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

export function isPinnedNotificationBubble(record: NotificationRecord): boolean {
  return record.bubble?.pinned === true
}

export function isArrivalBubbleSuppressed(record: NotificationRecord): boolean {
  return !isPinnedNotificationBubble(record) && record.bubbleDismissed === true
}

export function isPendingUpdateNotification(record: NotificationRecord): boolean {
  if (record.source === 'desktop-update') return true
  return record.source === 'plugin-update' && record.action?.type === 'open-plugin' && record.action.update !== undefined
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
  const tailWidth = tail.getBoundingClientRect().width || 20
  const tailLeft = centerX - left - tailWidth * bubbleTailTipRatio
  tail.style.right = 'auto'
  tail.style.left = `${Math.max(4, Math.min(tailLeft, width - tailWidth - 4))}px`
}

function EmptyBubble({ anchor, text, maxWidth }: { anchor: HTMLButtonElement; text: string; maxWidth?: number }): React.JSX.Element {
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
  readonly maxWidth?: number
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

export function ArrivalBubble({ anchor, record, onOpen, onClose, onActivityChange, updatePlugin, openDesktopUpdate, answerQuestion, maxWidth, t }: ArrivalBubbleProps): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [closeHovered, setCloseHovered] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [replying, setReplying] = useState(false)
  const [reply, setReply] = useState('')
  const [selectedOptions, setSelectedOptions] = useState<readonly string[]>([])
  const [replyFailed, setReplyFailed] = useState(false)
  const question = record.bubble?.question
  const firstQuestion = question?.questions[0]
  const questionOptions = firstQuestion?.options ?? []
  const pluginUpdate = record.action?.type === 'open-plugin' && record.action.update !== undefined ? record.action : undefined
  const desktopPhase = record.action?.type === 'desktop-update' ? record.action.phase : undefined
  const desktopActionLabel = desktopPhase === undefined ? undefined : desktopUpdateBubbleAction(desktopPhase, t)
  const hasRichContent = question !== undefined || pluginUpdate !== undefined || desktopPhase !== undefined
  const showClose = notificationBubbleShowsClose(record)
  useClientLayoutEffect(() => {
    const el = bubble.current
    if (!el) return
    const position = () => positionBubbleAbove(el, anchor)
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [anchor, record])
  useEffect(() => { onActivityChange(hovered || focused) }, [hovered, focused, onActivityChange])
  useEffect(() => () => { onActivityChange(false) }, [onActivityChange])
  const submitQuestionReply = async (): Promise<void> => {
    if (replying || answerQuestion === undefined || question === undefined || firstQuestion === undefined) return
    if (reply.trim() === '' && selectedOptions.length === 0) return
    setReplying(true)
    setReplyFailed(false)
    try {
      const answers = question.questions.map((item, index) => index === 0
        ? questionReplyDraft(firstQuestion, selectedOptions, reply)
        : { selected: [] })
      await answerQuestion(record, answers)
      setReply('')
      setSelectedOptions([])
    } catch {
      setReplyFailed(true)
    } finally {
      setReplying(false)
    }
  }
  return createPortal(<div ref={bubble} role={hasRichContent ? 'dialog' : 'button'} tabIndex={hasRichContent ? -1 : 0} data-notification-arrival-bubble=""
    aria-label={`${t('notificationBubbleSummary', { title: record.title, message: record.message })} ${t('notificationBubbleHint')}`}
    aria-haspopup={hasRichContent ? undefined : 'menu'} onClick={hasRichContent ? undefined : onOpen}
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}
    onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
    }}
    onKeyDown={event => {
      if (hasRichContent) return
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      onOpen()
    }}
    style={{
      background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-xl)', color: 'inherit', cursor: hasRichContent ? 'default' : 'pointer',
      font: 'inherit', padding: 0, pointerEvents: 'auto', position: 'fixed', textAlign: 'start',
      width: 'max-content', maxWidth: maxWidth ?? 'min(560px, calc(100vw - 16px))', zIndex: 1100,
    }}>
    <UserMessageBubble style={{ position: 'relative', ...bubbleTextStyle }}>
      {showClose && <button type="button" aria-label={t('notificationBubbleClose')} data-notification-bubble-close=""
        onClick={event => { event.stopPropagation(); onClose() }} onPointerDown={event => event.stopPropagation()}
        onKeyDown={event => event.stopPropagation()}
        onPointerEnter={() => setCloseHovered(true)} onPointerLeave={() => setCloseHovered(false)}
        onFocus={() => setCloseHovered(true)} onBlur={() => setCloseHovered(false)}
        style={{ ...bubbleCloseStyle, ...(closeHovered ? bubbleCloseHoverStyle : {}) }}><IconCloseOutlineRegular size={14} /></button>}
      {!hasRichContent && <>
        <span style={{ display: 'block', overflowWrap: 'anywhere', paddingRight: 18 }}>
          {t('notificationBubbleSummary', { title: record.title, message: record.message })}
        </span>
        <span style={{ color: 'var(--dsw-alias-label-tertiary)', display: 'block', paddingRight: 18 }}>
          {t('notificationBubbleHint')}
        </span>
      </>}
      {hasRichContent && question === undefined && <>
        <span style={bubbleTitleStyle}>{record.title}</span>
        <div style={bubbleUpdateRowStyle} data-notification-update-bubble-row="">
          <span style={bubbleUpdateMessageStyle}>{record.message}</span>
        {pluginUpdate !== undefined && <div style={bubbleUpdateActionStyle}>
          <Button size="sm" variant="primary" disabled={updating} onClick={event => {
            event.stopPropagation()
            if (updating) return
            setUpdating(true)
            void updatePlugin(record).finally(() => setUpdating(false))
          }}>{t(updating ? 'updating' : 'confirmUpdate')}</Button>
        </div>}
        {desktopActionLabel !== undefined && openDesktopUpdate !== undefined && <div style={bubbleUpdateActionStyle}>
          <Button size="sm" variant="primary" onClick={event => { event.stopPropagation(); openDesktopUpdate() }}>
            {desktopActionLabel}
          </Button>
        </div>}
        </div>
      </>}
      {question !== undefined && firstQuestion !== undefined && <>
        <span style={bubbleMetaStyle}>{t('questionBubbleOrigin', { name: record.message })}</span>
        {firstQuestion.header !== undefined && <span style={bubbleMetaStyle}>{firstQuestion.header}</span>}
        <span style={bubbleQuestionStyle}>{firstQuestion.question}</span>
        {firstQuestion.detail !== undefined && <span style={bubbleMessageStyle}>{firstQuestion.detail}</span>}
        {questionOptions.length > 0 && <div role="group" aria-label={t('questionBubbleOptions')} style={bubbleOptionListStyle}>
          {questionOptions.map((option, optionIndex) => {
            const selected = selectedOptions.includes(option.label)
            const optionMarker = firstQuestion.multiSelect === true
              ? <span aria-hidden="true" data-question-option-marker="checkbox" style={bubbleOptionCheckboxStyle}>
                <span style={{ ...bubbleOptionCheckboxBoxStyle, ...(selected ? bubbleOptionCheckboxCheckedStyle : {}) }}>{selected && <IconCheckOutlineRegular size={12} />}</span>
              </span>
              : <span aria-hidden="true" data-question-option-marker="number" style={bubbleOptionMarkerStyle}>{optionIndex + 1}</span>
            const optionButton = <Button key={option.label} size="sm" variant="ghost"
              aria-pressed={selected} data-question-option={option.label} style={{ ...bubbleOptionButtonStyle, ...(selected ? bubbleOptionButtonSelectedStyle : {}) }}
              onClick={event => {
                event.stopPropagation()
                setReplyFailed(false)
                setSelectedOptions(current => toggleQuestionOption(firstQuestion, current, option.label))
                if (firstQuestion.multiSelect !== true) setReply('')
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
        {question.questions.length > 1 && <span style={bubbleMetaStyle}>
          {t('questionBubbleMore', { count: String(question.questions.length - 1) })}
        </span>}
        <form style={bubbleReplyFormStyle} onSubmit={event => { event.preventDefault(); void submitQuestionReply() }} onClick={event => event.stopPropagation()}>
          <span data-question-reply-input="" style={bubbleReplyInputWrapStyle}>
            <Input value={reply} onChange={event => {
              const value = event.target.value
              setReply(value)
              if (firstQuestion.multiSelect !== true && value.trim() !== '') setSelectedOptions([])
            }} disabled={replying}
              placeholder={t('questionBubblePlaceholder')} aria-label={t('questionBubblePlaceholder')} />
          </span>
          <Button type="submit" size="sm" variant="primary" style={bubbleReplyButtonStyle} disabled={replying || (reply.trim() === '' && selectedOptions.length === 0)}>
            {t(replying ? 'questionBubbleSending' : 'questionBubbleSend')}
          </Button>
        </form>
        {replyFailed && <span role="alert" style={bubbleErrorStyle}>{t('questionBubbleFailed')}</span>}
      </>}
      <svg data-notification-bubble-tail="" aria-hidden="true" width="20" height="12" viewBox="0 0 20 12" style={{ position: 'absolute', right: 8, bottom: -10, overflow: 'visible' }} fill="var(--dsw-specific-bubble)"><path d="M1 0C2 5 6 9 17 11C13 8 12 4 13 0Z" /></svg>
    </UserMessageBubble>
  </div>, document.body)
}

export function NotificationBell({ wide, center, openBundle, openSession, updatePlugin, openDesktopUpdate, answerQuestion, t }: NotificationBellProps): React.JSX.Element | null {
  const notifications = useSyncExternalStore(center.subscribe, center.getSnapshot, center.getSnapshot)
  const bubbleNotifications = useSyncExternalStore(center.subscribe, center.getBubbleSnapshot, center.getBubbleSnapshot)
  const allNotifications = useMemo(() => [...notifications, ...bubbleNotifications].sort((left, right) => right.createdAt - left.createdAt), [notifications, bubbleNotifications])
  const [open, setOpen] = useState(false)
  const [emptyPulse, setEmptyPulse] = useState(0)
  const [arrivalBubbleId, setArrivalBubbleId] = useState<string | null>(null)
  const [arrivalQueue, setArrivalQueue] = useState<string[]>([])
  const [bubbleActive, setBubbleActive] = useState(false)
  const [stream, setStream] = useState<HTMLDivElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [bubbleWidthLimit, setBubbleWidthLimit] = useState<number | null>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  const [placement, setPlacement] = useState({ top: 12, right: 6 })
  const arrivalBubble = arrivalBubbleId === null ? null : allNotifications.find(record => record.id === arrivalBubbleId) ?? null
  const onClose = useCallback(() => { setOpen(false) }, [])
  const onActivate = useCallback((record: NotificationRecord): void => {
    const action = record.action
    if (!action) return
    setOpen(false)
    if (action.type === 'open-session') openSession(action.sessionId)
    else if (action.type === 'open-plugin') openBundle(action.packageName)
    else openDesktopUpdate?.()
  }, [openBundle, openSession, openDesktopUpdate])
  const hasNotifications = notifications.length > 0
  const unread = notifications.filter(notificationNeedsAttention)
  const announced = useRef(initiallyAnnouncedNotificationIds(allNotifications))
  const newestArrival = newestUnannouncedNotification(allNotifications, announced.current)
  const label = unread.length ? t('bellWithNotifications', { count: String(unread.length) }) : t('bell')
  const showEmpty = !hasNotifications && bubbleNotifications.length === 0 && emptyPulse > 0
  const announcement = showEmpty ? t('empty') : newestArrival
    ? t('notificationAnnouncement', { title: newestArrival.title, count: String(unread.length + bubbleNotifications.length) }) : ''
  useEffect(() => {
    const current = new Set(allNotifications.map(record => record.id))
    const fresh = allNotifications.filter(record => !record.read
      && !isArrivalBubbleSuppressed(record) && !announced.current.has(record.id))
    for (const id of announced.current) if (!current.has(id)) announced.current.delete(id)
    for (const id of current) announced.current.add(id)
    if (fresh.length === 0 || open) return
    setArrivalQueue(queue => {
      const queued = new Set(queue)
      if (arrivalBubbleId !== null) queued.add(arrivalBubbleId)
      return [...queue, ...fresh.filter(record => !queued.has(record.id)).map(record => record.id)]
    })
  }, [allNotifications, open, arrivalBubbleId])
  useEffect(() => {
    if (arrivalBubbleId !== null || arrivalQueue.length === 0 || open) return
    const [next, ...rest] = arrivalQueue
    setArrivalQueue(rest)
    const record = allNotifications.find(candidate => candidate.id === next)
    if (record === undefined) return
    if (record.read) return
    if (!isPinnedNotificationBubble(record) && record.bubbleDismissed === true) return
    setArrivalBubbleId(next)
    setBubbleActive(false)
  }, [arrivalBubbleId, arrivalQueue, open, allNotifications])
  useEffect(() => {
    if (arrivalBubbleId === null || arrivalBubble === null) return
    const timeout = notificationBubbleTimeout(arrivalBubble, bubbleActive)
    if (timeout === undefined) return
    const timer = setTimeout(() => {
      setArrivalBubbleId(current => current === arrivalBubbleId ? null : current)
    }, timeout)
    return () => clearTimeout(timer)
  }, [arrivalBubbleId, arrivalBubble, bubbleActive])
  useEffect(() => {
    const present = new Set(allNotifications.map(record => record.id))
    setArrivalQueue(queue => queue.every(id => present.has(id)) ? queue : queue.filter(id => present.has(id)))
    const current = arrivalBubbleId === null ? undefined : allNotifications.find(record => record.id === arrivalBubbleId)
    if (arrivalBubbleId !== null && (current === undefined || current.read || current.bubbleDismissed === true)) {
      setArrivalBubbleId(null)
      setBubbleActive(false)
    }
  }, [allNotifications, arrivalBubbleId])
  const onBubbleActivityChange = useCallback((active: boolean) => { setBubbleActive(active) }, [])
  const onBubbleClose = useCallback((record: NotificationRecord): void => {
    setArrivalBubbleId(current => current === record.id ? null : current)
    setBubbleActive(false)
    if (isQuestionNotificationBubble(record)) center.dismiss(record.id)
    else if (record.bubble?.persistent === true && record.bubbleDismissed !== true) center.replace({ ...record, bubbleDismissed: true })
  }, [center])
  const onBellClick = () => {
    if (hasNotifications) {
      const keepBubble = arrivalBubble !== null && (isPinnedNotificationBubble(arrivalBubble) || isQuestionNotificationBubble(arrivalBubble))
      if (!keepBubble) setArrivalBubbleId(null)
      setArrivalQueue(queue => queue.filter(id => {
        const record = allNotifications.find(candidate => candidate.id === id)
        return record !== undefined && (isPinnedNotificationBubble(record) || isQuestionNotificationBubble(record))
      }))
      if (!keepBubble) setBubbleActive(false)
      setOpen(value => !value)
    } else if (bubbleNotifications.length === 0) setEmptyPulse(value => value + 1)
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
      const next = {
        top: Math.round(accountRect.top + (accountRect.height - 30) / 2 - rootRect.top),
        right: Math.round(Math.max(4, rootRect.right - accountRect.right + 4)),
      }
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
          <BellIcon ringOn={allNotifications} emptyPulse={showEmpty ? emptyPulse : 0} />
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
            markRead={center.markRead} onActivate={onActivate} updatePlugin={updatePlugin} openDesktopUpdate={openDesktopUpdate} t={t} />)}
        </div>
      </div>}
    </Menu>
    {arrivalBubble !== null && !open && bellRef.current && <ArrivalBubble key={arrivalBubble.id}
      anchor={bellRef.current} record={arrivalBubble} maxWidth={bubbleWidthLimit ?? undefined} t={t} updatePlugin={updatePlugin} openDesktopUpdate={openDesktopUpdate} answerQuestion={answerQuestion}
      onActivityChange={onBubbleActivityChange} onClose={() => onBubbleClose(arrivalBubble)}
      onOpen={() => { setArrivalBubbleId(null); setArrivalQueue([]); setBubbleActive(false); if (hasNotifications) setOpen(true) }} />}
    {showEmpty && bellRef.current && <EmptyBubble key={emptyPulse} anchor={bellRef.current} text={t('empty')} maxWidth={bubbleWidthLimit ?? undefined} />}
  </div>
}
