import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  ICON_REGULAR_STROKE: 1,
  Button: 'button',
  Checkbox: ({ label, checked, disabled }: { label: string; checked: boolean; disabled: boolean }) =>
    createElement('label', null, createElement('input', { type: 'checkbox', checked, disabled, readOnly: true }), label),
  FishLogo: () => createElement('span', { 'data-mock-fish-logo': '' }),
  IconCheckOutlineRegular: () => createElement('span', { 'data-mock-check': '' }),
  IconDownloadOutlineRegular: () => null,
  IconCloseOutlineRegular: () => null,
  Input: 'input',
  Menu: ({ anchor, children }: { anchor: ReactNode; children?: ReactNode }) =>
    createElement('div', { 'data-mock-menu': '' }, anchor, children),
  Tooltip: ({ children, label, portal }: { children: ReactNode; label?: string; portal?: boolean }) =>
    createElement('span', { 'data-mock-tooltip': label ?? '', 'data-mock-tooltip-portal': portal ? '' : undefined }, children),
  UserMessageBubble: ({ children, style }: { children?: ReactNode; style?: object }) => createElement('div', { style }, children),
}))
vi.mock('react-dom', () => ({ createPortal: (node: ReactNode) => node }))

import { ArrivalBubble, NotificationBell, NOTIFICATION_BUBBLE_COOLDOWN_MS, NOTIFICATION_BUBBLE_FONT_SIZE, NOTIFICATION_BUBBLE_LIFETIME_MS, NOTIFICATION_BUBBLE_TAIL_SELECTOR, MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID, bubbleCooldownRemaining, bubbleMaxWidthForSidebar, bubbleTailPlacement, notificationBellPinsToCorner, sidebarWidthForAnchor, sidebarRightForAnchor, bubbleFrameLeft, initiallyAnnouncedNotificationIds, isArrivalBubbleSuppressed, isPersistentNotificationBubble, nextBubbleQueue, isQuestionNotificationBubble, newestUnannouncedNotification, notificationBubbleShowsClose, notificationBubbleTimeout, notificationNeedsAttention, memoryUpgradeNoticeTransition } from '../src/client/notifications/NotificationBell.tsx'
import { NOTIFICATION_BELL_FOOTER_SEAT_SIZE, notificationBellWidePlacement } from '../src/client/notifications/NotificationBell.tsx'
import { NotificationItem, notificationItemActionable } from '../src/client/notifications/NotificationItem.tsx'
import { createNotificationCenter, isPendingUpdateNotification, isPinnedNotificationRecord, isRestartRequiredNotification } from '../src/client/notifications/center.ts'
import { zh } from '../src/client/notifications/locales.ts'
import { MemoryMaintenanceNotifications } from '../src/client/notifications/MemoryMaintenanceNotifications.tsx'
import { createMemoryMaintenanceController } from '../src/client/notifications/memory-maintenance-notifications.ts'
import { MEMORY_PROJECT_REGISTRATION_QUESTION_ID } from '../src/shared/memory-registration.ts'

const translate = (key: keyof typeof zh, params: Record<string, string> = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), zh[key]) as never

describe('notification bell', () => {
  it('没有消息时不渲染列表面板，也不宣告可展开菜单', () => {
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html).not.toContain('data-plugin-notification-center')
    expect(html).not.toContain('aria-haspopup')
    expect(html).not.toContain('当前没有消息')
    expect(html).not.toContain('通知中心')
    expect(html).not.toContain('上次检查')
    expect(html).not.toContain('所有插件均为最新')
    expect(html).not.toContain('立即检查')
    expect(html).not.toContain('disabled=""')
    expect(html).not.toContain('data-plugin-notification-dot')
  })

  it('shows the blue dot and the stream for queued notifications', () => {
    const center = createNotificationCenter()
    center.publish({ id: 'plugin-update:a', source: 'plugin-update', title: '插件更新', message: '工具 有新版本', createdAt: 10 })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html).toContain('data-plugin-notification-dot=""')
    expect(html).toContain('aria-label="通知，1 条未读"')
    expect(html).toContain('data-notification-unread')
    expect(html).toContain('通知中心')
    expect(html).toContain('插件更新')
    expect(html).toContain('工具 有新版本')
    expect(html).toContain('全部清除')
    expect(html).not.toContain('立即检查')
    expect(html).not.toContain('data-notification-arrival-bubble')
  })

  it('铃铛提示通过 portal 脱离侧栏的层叠上下文', () => {
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html).toContain(`data-mock-tooltip="${translate('bell')}" data-mock-tooltip-portal=""`)
  })

  it('桌面端零宽隐藏侧栏时，通知铃铛移到窗口左下角', () => {
    expect(notificationBellPinsToCorner(false, 'win32', true)).toBe(true)
    expect(notificationBellPinsToCorner(false, 'darwin', false)).toBe(true)
    expect(notificationBellPinsToCorner(true, 'darwin', false)).toBe(false)
    expect(notificationBellPinsToCorner(false, 'linux', false)).toBe(false)
    expect(notificationBellPinsToCorner(false, undefined, false)).toBe(false)
    const documentElement = { dataset: { platform: 'win32' }, hasAttribute: (name: string) => name === 'data-windows-titlebar' }
    vi.stubGlobal('document', { body: {}, documentElement })
    try {
      const html = renderToStaticMarkup(createElement(NotificationBell, {
        wide: false, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
      }))
      expect(html).toContain('data-plugin-notification-bell=""')
      expect(html).toContain('position:fixed')
      expect(html).toContain('left:12px')
      expect(html).toContain('bottom:12px')
    } finally {
      vi.unstubAllGlobals()
    }
    const webRail = renderToStaticMarkup(createElement(NotificationBell, {
      wide: false, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(webRail).not.toContain('position:fixed')
  })

  it('treats only unread notifications not announced before as a new-arrival bubble candidate', () => {
    const record = { id: 'turn:a:1', source: 'turn', title: '本轮已完成', message: '会话 · 耗时 3s', createdAt: 10 }
    expect(newestUnannouncedNotification([record], new Set())).toEqual(record)
    expect(newestUnannouncedNotification([record], new Set([record.id]))).toBeUndefined()
    expect(newestUnannouncedNotification([{ ...record, read: true }], new Set())).toBeUndefined()
    const summary = zh.notificationBubbleSummary.replace('{title}', record.title).replace('{message}', record.message)
    expect(summary).toBe('本轮已完成 · 会话 · 耗时 3s')
    expect(summary).not.toContain('新通知')
    expect(zh.notificationAnnouncement.replace('{title}', record.title).replace('{count}', '1')).toBe('本轮已完成（共 1 条）')
    expect(zh.notificationAnnouncement).not.toContain('新通知')
    expect(zh.notificationBubbleHint).toBe('点击查看详情')
    expect(NOTIFICATION_BUBBLE_LIFETIME_MS).toBe(5500)
    expect(NOTIFICATION_BUBBLE_COOLDOWN_MS).toBe(1500)
    expect(bubbleCooldownRemaining(1000, 1000)).toBe(1500)
    expect(bubbleCooldownRemaining(1000, 2200)).toBe(300)
    expect(bubbleCooldownRemaining(1000, 3000)).toBe(0)
    expect(NOTIFICATION_BUBBLE_FONT_SIZE).toBe(14)
    expect(bubbleFrameLeft(400, 360, 1200)).toBe(220)
    expect(bubbleFrameLeft(20, 300, 1200)).toBe(8)
    expect(bubbleFrameLeft(1000, 360, 1200)).toBe(820)
    expect(bubbleFrameLeft(1100, 360, 1100)).toBe(732)
  })

  it('无操作摘要气泡不显示查看详情，也不再宣告为可点击按钮', () => {
    vi.stubGlobal('document', { body: {} })
    try {
      const record = { id: MEMORY_UPGRADE_MAINTENANCE_NOTICE_ID, source: 'memory-upgrade', title: '项目记忆', message: zh.memoryUpgradeMaintaining, createdAt: 1, bubble: { persistent: true } }
      const html = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(),
      }))
      expect(html).toContain('正在维护记忆......')
      expect(html).not.toContain('新通知：')
      expect(html).not.toContain('项目记忆')
      expect(html).not.toContain('点击查看详情')
      expect(html).not.toContain('role="button"')
      expect(html).not.toContain('aria-haspopup')
      const subproject = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record: { ...record, message: zh.memorySubprojectMaintaining }, t: translate,
        onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(), updatePlugin: vi.fn(),
        openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(),
      }))
      expect(subproject).toContain('正在关联子项目记忆......')
      expect(subproject).not.toContain('新通知：')
      expect(subproject).not.toContain('项目记忆 ·')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('维护从进行中变为结束且无待答问题时才产生一次完成提醒', () => {
    expect(memoryUpgradeNoticeTransition(false, true, true, 0)).toEqual({ wasMaintaining: true, notice: 'maintaining' })
    expect(memoryUpgradeNoticeTransition(true, false, true, 1)).toEqual({ wasMaintaining: true, notice: undefined })
    expect(memoryUpgradeNoticeTransition(true, false, true, 0)).toEqual({ wasMaintaining: false, notice: 'completed' })
    expect(memoryUpgradeNoticeTransition(false, false, true, 0)).toEqual({ wasMaintaining: false, notice: undefined })
    expect(zh.memoryUpgradeCompleted).toBe('记忆维护已完成')
    expect(zh.memorySubprojectMaintaining).toBe('正在关联子项目记忆......')
  })

  it('最后一条已读后只去掉蓝点，已读记录仍可打开', () => {
    const center = createNotificationCenter()
    const record = { id: 'a', source: 'turn', title: '已完成', message: '问候' }
    center.publish(record, { ...record, id: 'b' })
    const render = () => renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    center.markRead('a')
    expect(render()).toContain('aria-label="通知，1 条未读"')
    center.markRead('b')
    const read = render()
    expect(read).not.toContain('data-plugin-notification-dot')
    expect(read).not.toContain('data-notification-unread')
    expect(read).toContain('共 2 条通知')
    expect(read).toContain('问候')
    center.publish({ ...record, id: 'c' })
    expect(render()).toContain('data-plugin-notification-dot')
  })

  it('更新按钮与插件详情是两个独立的操作', () => {
    const center = createNotificationCenter()
    center.publish({ id: 'plugin-update:x@2', source: 'plugin-update', title: '插件更新', message: 'x',
      action: { type: 'open-plugin', packageName: 'x', update: { from: '1', to: '2' } } })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    const content = html.slice(html.indexOf('data-notification-id'))
    expect(content).toContain('>更新</button>')
    expect(content.indexOf('</button>')).toBeLessThan(content.indexOf('>更新</button>'))
    expect(html).not.toContain('确认更新')
  })

  it('renders a newest-first message stream that can hold unrelated notification sources', () => {
    const center = createNotificationCenter()
    center.publish({ id: 'older', source: 'plugin-update', title: '旧通知', message: 'old', createdAt: 10 })
    center.publish({ id: 'newer', source: 'other', title: '新通知', message: 'new', createdAt: 20 })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html.indexOf('新通知')).toBeLessThan(html.indexOf('旧通知'))
    expect(html).toContain('共 2 条通知')
    expect(html).toContain('role="status" aria-live="polite"')
  })

  it('keeps separate shell and clapper pivots at the host button sizes in both layouts', () => {
    for (const wide of [true, false]) {
      const html = renderToStaticMarkup(createElement(NotificationBell, {
        wide, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
      }))
      expect(html).toContain('<svg width="18" height="18"')
      expect(html).toContain('stroke="currentColor"')
      expect(html).toContain('stroke-width="1"')
      expect(html).toContain('vector-effect="non-scaling-stroke"')
      expect(html).toContain('<g style="transform-origin:8px 2.35px">')
      const clapper = html.match(/<path style="transform-origin:8px 7[.]5px"[^>]*>/)?.[0]
      expect(clapper).toContain('stroke="var(--dsw-alias-brand-primary-new-colorprimary-new-color)"')
      if (wide) expect(html).toContain('height:30px;width:30px')
      else expect(html).toContain('height:36px;width:36px')
    }
  })

  it('宽侧栏的铃铛只在 footer action 行占 36×36 座位，不再用整行宽度挤掉其他插件入口', () => {
    expect(NOTIFICATION_BELL_FOOTER_SEAT_SIZE).toBe(36)
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    const opening = html.match(/<div[^>]*data-plugin-notification-bell=""[^>]*>/)?.[0] ?? ''
    expect(opening).toContain('width:36px')
    expect(opening).toContain('height:36px')
    expect(opening).toContain('flex:none')
    expect(opening).toContain('margin-left:auto')
    expect(opening).toContain('margin-bottom:-36px')
    expect(opening).not.toContain('width:100%')
  })

  it('宽侧栏的铃铛按账号按钮矩形定位，账号行右侧另有入口时随按钮缩小的右边界内缩', () => {
    expect(notificationBellWidePlacement({ top: 100, right: 500 }, { top: 200, right: 500, height: 44 })).toEqual({ top: 107, right: 4 })
    expect(notificationBellWidePlacement({ top: 100, right: 500 }, { top: 200, right: 474, height: 44 })).toEqual({ top: 107, right: 30 })
  })

  it('常驻更新气泡重新加载后仍待用户关闭，悬停或聚焦时暂停倒计时', () => {
    const persistent = { id: 'plugin-update:x@2', source: 'plugin-update', title: '插件更新', message: 'x', createdAt: 10, bubble: { persistent: true } }
    const ordinary = { ...persistent, bubble: undefined }
    expect(isPersistentNotificationBubble(persistent)).toBe(true)
    expect(isPersistentNotificationBubble(ordinary)).toBe(false)
    expect(initiallyAnnouncedNotificationIds([persistent]).has(persistent.id)).toBe(false)
    expect(initiallyAnnouncedNotificationIds([{ ...persistent, read: true }]).has(persistent.id)).toBe(true)
    expect(initiallyAnnouncedNotificationIds([{ ...persistent, bubbleDismissed: true }]).has(persistent.id)).toBe(true)
    expect(notificationBubbleTimeout(persistent, false)).toBeUndefined()
    expect(notificationBubbleTimeout(ordinary, false)).toBe(5500)
    expect(notificationBubbleTimeout(ordinary, true)).toBeUndefined()
    expect(newestUnannouncedNotification([{ ...persistent, bubbleDismissed: true }], new Set())).toBeUndefined()
  })

  it('DSH 版本更新气泡 pinned：看到并标为已读后不再是气泡候选，重载也不再补弹', () => {
    const pinned = { id: 'desktop-update:0.4.0', source: 'desktop-update', title: 'DSH 新版本', message: '0.4.0 已可用', createdAt: 10, bubble: { persistent: true, pinned: true } }
    expect(isPinnedNotificationRecord(pinned)).toBe(true)
    expect(isArrivalBubbleSuppressed({ ...pinned, bubbleDismissed: true })).toBe(false)
    expect(newestUnannouncedNotification([{ ...pinned, read: true }], new Set())).toBeUndefined()
    expect(initiallyAnnouncedNotificationIds([{ ...pinned, read: true }]).has(pinned.id)).toBe(true)
    expect(initiallyAnnouncedNotificationIds([{ ...pinned, bubbleDismissed: true }]).has(pinned.id)).toBe(false)
    expect(NOTIFICATION_BUBBLE_TAIL_SELECTOR).toBe('[data-notification-bubble-tail]')
  })

  it('会话提醒能越过常驻更新，操作中的气泡不被替换，已读和已消费的消息不再排队', () => {
    const update = { id: 'update', source: 'desktop-update', title: '更新', message: '', createdAt: 1, bubble: { persistent: true, pinned: true } }
    const turn = { id: 'turn', source: 'turn', title: '任务', message: '', createdAt: 2, action: { type: 'open-session' as const, sessionId: 's' } }
    const question = { ...turn, id: 'question', bubble: { question: { key: 'q', sessionId: 's', questions: [] } } }
    const queue = nextBubbleQueue(['update'], [turn, update], [turn], false, true)
    expect(queue).toEqual(['update', 'turn'])
    const resumed = nextBubbleQueue(queue, [question, turn, update], [question], false, false)
    expect(resumed).toEqual(['turn', 'update', 'question'])
    expect(nextBubbleQueue(resumed, [question, update], [], false, false)).toEqual(['question', 'update'])
    expect(nextBubbleQueue(resumed, [update], [], false, false)).toEqual(['update'])
    expect(nextBubbleQueue(resumed, [{ ...update, read: true }], [], false, false)).toEqual([])
    expect(nextBubbleQueue([], [question, turn], [question, turn], true, false)).toEqual(['question'])
  })

  it('常驻更新气泡和提问气泡有右上角关闭叉号，普通摘要气泡没有', () => {
    const persistent = { id: 'plugin-update:x@2', source: 'plugin-update', title: '插件更新', message: 'x', createdAt: 10, bubble: { persistent: true } }
    const pinned = { ...persistent, id: 'desktop-update:0.4.0', source: 'desktop-update', bubble: { persistent: true, pinned: true } }
    const ordinary = { ...persistent, bubble: undefined }
    const question = { ...persistent, id: 'pending:b:k', source: 'pending', bubble: { question: { sessionId: 'b', key: 'k', questions: [{ id: 'q1', question: '继续吗？' }] } } }
    expect(notificationBubbleShowsClose(persistent)).toBe(true)
    expect(notificationBubbleShowsClose(pinned)).toBe(true)
    expect(notificationBubbleShowsClose(ordinary)).toBe(false)
    expect(isQuestionNotificationBubble(question)).toBe(true)
    expect(notificationBubbleShowsClose(question)).toBe(true)
    expect(notificationBubbleTimeout(question, false)).toBeUndefined()
  })

  it('消息流 DSH 更新卡片横向排布，独立更新按钮在标题说明右侧且正文不再触发更新', () => {
    const record = { id: 'desktop-update:0.4.0', source: 'desktop-update', title: 'DSH 新版本', message: '0.4.0 已可用', createdAt: 10,
      action: { type: 'desktop-update' as const, phase: 'available' as const }, bubble: { persistent: true, pinned: true } }
    const html = renderToStaticMarkup(createElement(NotificationItem, {
      record, index: 0, markRead: vi.fn(), onActivate: vi.fn(), updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), t: translate,
    }))
    expect(html).toContain('role="menuitem" disabled=""')
    expect(html).toContain('>更新</button>')
    expect(html).toContain('data-mock-fish-logo')
    expect(html).toContain('flex-direction:row')
    expect(html).toContain('align-items:center')
    expect(html.indexOf('role="menuitem"')).toBeLessThan(html.indexOf('>更新</button>'))
    expect(notificationItemActionable(record)).toBe(false)
    expect(notificationItemActionable({ ...record, action: { type: 'open-session', sessionId: 'a' } })).toBe(true)
  })

  it('摘要气泡的更新按钮与标题说明同一行、在正文右侧，不再独占一行', () => {
    const record = { id: 'desktop-update:0.4.0', source: 'desktop-update', title: 'DSH 新版本', message: '0.4.0 已可用', createdAt: 10,
      action: { type: 'desktop-update' as const, phase: 'available' as const }, bubble: { persistent: true, pinned: true } }
    vi.stubGlobal('document', { body: {} })
    try {
      const html = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(),
      }))
      const start = html.indexOf('data-notification-update-bubble-row')
      const row = html.slice(html.lastIndexOf('<div', start), html.indexOf('data-notification-bubble-tail', start))
      expect(start).toBeGreaterThan(-1)
      expect(html.slice(0, start)).toContain('DSH 新版本')
      expect(row).toContain('display:flex')
      expect(row).toContain('align-items:center')
      expect(row).toContain('0.4.0 已可用')
      expect(row).toContain('>更新</button>')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('待更新的 DSH 或插件通知即使已读也保留铃铛蓝点，更新处理后才恢复普通已读规则', () => {
    const dsh = { id: 'desktop-update:0.4.0', source: 'desktop-update', title: 'DSH 新版本', message: 'x', createdAt: 10,
      action: { type: 'desktop-update' as const, phase: 'available' as const }, bubble: { persistent: true, pinned: true } }
    const plugin = { id: 'plugin-update:a@2', source: 'plugin-update', title: '插件更新', message: 'x', createdAt: 10,
      action: { type: 'open-plugin' as const, packageName: 'a', update: { from: '1', to: '2' } }, bubble: { persistent: true } }
    const finishedPlugin = { ...plugin, action: { type: 'open-plugin' as const, packageName: 'a' } }
    const restartPlugin = { ...plugin, action: { type: 'open-plugin' as const, packageName: 'a', restart: { version: '2', reason: 'no-hmr' as const } } }
    const ordinary = { id: 'turn:a:1', source: 'turn', title: '本轮已完成', message: 'x', createdAt: 10 }
    expect(isPendingUpdateNotification(dsh)).toBe(true)
    expect(isPendingUpdateNotification(plugin)).toBe(true)
    expect(isPendingUpdateNotification(finishedPlugin)).toBe(false)
    expect(isPendingUpdateNotification(restartPlugin)).toBe(true)
    expect(isRestartRequiredNotification(restartPlugin)).toBe(true)
    expect(isPendingUpdateNotification(ordinary)).toBe(false)
    expect(notificationNeedsAttention({ ...dsh, read: true })).toBe(true)
    expect(notificationNeedsAttention({ ...plugin, read: true })).toBe(true)
    expect(notificationNeedsAttention({ ...finishedPlugin, read: true })).toBe(false)
    expect(notificationNeedsAttention({ ...ordinary, read: true })).toBe(false)

    const center = createNotificationCenter()
    center.publish(dsh, plugin, ordinary)
    center.markRead(dsh.id, plugin.id, ordinary.id)
    expect(center.getSnapshot().every(record => record.read)).toBe(true)
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html).toContain('data-plugin-notification-dot=""')
    expect(html).toContain('aria-label="通知，2 条未读"')
    center.dismiss(dsh.id)
    center.replace(finishedPlugin)
    const after = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(after).not.toContain('data-plugin-notification-dot')
  })

  it('摘要气泡宽度受侧栏 120%、右边界 130% 和视口边距约束', () => {
    expect(bubbleMaxWidthForSidebar(420, 1200)).toBe(504)
    expect(bubbleMaxWidthForSidebar(420, 500)).toBe(484)
    expect(bubbleMaxWidthForSidebar(1000, 1200)).toBe(1184)
    expect(bubbleMaxWidthForSidebar(420, 1200, 300)).toBe(382)
    expect(bubbleFrameLeft(380, 504, 1200, 420 * 1.3)).toBe(42)
    expect(bubbleFrameLeft(380, 504, 1200, 420 * 1.3) + 504).toBe(546)
    const sidebar = { style: { width: '420px' }, getBoundingClientRect: () => ({ width: 420, right: 420 }), parentElement: null }
    const container = { style: { width: '100%' }, getBoundingClientRect: () => ({ width: 999 }), parentElement: sidebar }
    expect(sidebarWidthForAnchor({ parentElement: container } as unknown as HTMLElement)).toBe(420)
    expect(sidebarRightForAnchor({ parentElement: container } as unknown as HTMLElement)).toBe(420)
    const seat = { style: { width: '36px' }, hasAttribute: (name: string) => name === 'data-plugin-notification-bell', getBoundingClientRect: () => ({ width: 36, right: 36 }), parentElement: container }
    expect(sidebarWidthForAnchor({ parentElement: seat } as unknown as HTMLElement)).toBe(420)
    expect(sidebarRightForAnchor({ parentElement: seat } as unknown as HTMLElement)).toBe(420)
  })

  it('侧栏收起后铃铛在气泡左半边时，尾巴镜像并把尖端对准铃铛中心', () => {
    expect(bubbleTailPlacement(250, 100, 300, 20)).toEqual({ left: 133, mirrored: false })
    const collapsed = bubbleTailPlacement(28, 8, 480, 20)
    expect(collapsed).toEqual({ left: 17, mirrored: true })
    expect(collapsed.left + 3).toBe(28 - 8)
  })

  it('普通摘要、富内容和提问等各类到达气泡共用同一个侧栏宽度上限', () => {
    vi.stubGlobal('document', { body: {} })
    try {
      const maxWidth = bubbleMaxWidthForSidebar(420, 1200)
      const props = { anchor: {} as HTMLButtonElement, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn() }
      const records = [
        { id: 'summary', source: 'turn', title: '完成', message: '结果', createdAt: 1 },
        { id: 'plugin', source: 'plugin-update', title: '插件更新', message: '有更新', createdAt: 1,
          action: { type: 'open-plugin' as const, packageName: 'x', update: { from: '1', to: '2' } }, bubble: { persistent: true } },
        { id: 'desktop', source: 'desktop-update', title: 'DSH 新版本', message: '可更新', createdAt: 1,
          action: { type: 'desktop-update' as const, phase: 'available' as const } },
        { id: 'question', source: 'pending', title: '等待回答', message: '会话', createdAt: 1,
          action: { type: 'open-session' as const, sessionId: 's' },
          bubble: { question: { sessionId: 's', key: 'k', questions: [{ id: 'q', question: '继续吗？' }] } } },
      ]
      for (const record of records) {
        const html = renderToStaticMarkup(createElement(ArrivalBubble, { ...props, record, maxWidth }))
        expect(html).toContain(`max-width:${maxWidth}px`)
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('会话摘要直接跳转，不宣告菜单；插件气泡提供更新按钮，下载时气泡和卡片都显示进度条', () => {
    vi.stubGlobal('document', { body: {} })
    try {
      const base = { id: 'id', source: 'turn', title: '已完成', message: '会话 A', createdAt: 1 }
      const props = { anchor: {} as HTMLButtonElement, t: translate, onOpen: vi.fn(), onClose: vi.fn(),
        onActivityChange: vi.fn(), updatePlugin: vi.fn(), openDesktopUpdate: vi.fn() }
      const turn = renderToStaticMarkup(createElement(ArrivalBubble, { ...props,
        record: { ...base, action: { type: 'open-session', sessionId: 'a' } } }))
      expect(turn).toContain('已完成 · 会话 A')
      expect(turn).not.toContain('新通知：')
      expect(turn).toContain('前往会话')
      expect(turn).not.toContain('aria-haspopup')
      const plugin = renderToStaticMarkup(createElement(ArrivalBubble, { ...props,
        record: { ...base, source: 'plugin-update', bubble: { persistent: true, pinned: true },
          action: { type: 'open-plugin', packageName: 'a', update: { from: '1', to: '2' } } } }))
      expect(plugin).toContain('>更新</button>')
      const record = { ...base, source: 'desktop-update', message: '正在下载 DSH',
        action: { type: 'desktop-update' as const, phase: 'downloading' as const, percent: 42.9 } }
      const bubble = renderToStaticMarkup(createElement(ArrivalBubble, { ...props, record }))
      const card = renderToStaticMarkup(createElement(NotificationItem, { ...props, record, index: 0, markRead: vi.fn(), onActivate: vi.fn() }))
      for (const html of [bubble, card]) {
        expect(html).toContain('<progress max="100" value="42.9" aria-label="正在下载 DSH"')
        expect(html).toContain('>查看进度</button>')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('需要重启的通知在气泡和卡片中显示同一主题的重启说明与原因', () => {
    vi.stubGlobal('document', { body: {} })
    try {
      const record = { id: 'plugin-update:a@2.0.0', source: 'plugin-update', title: zh.restart,
        message: 'a 2.0.0 已更新，重启 DSH 后生效', createdAt: 10, transient: true,
        bubble: { persistent: true, pinned: true },
        action: { type: 'open-plugin' as const, packageName: 'a', restart: { version: '2.0.0', reason: 'no-hmr' as const } } }
      const props = { anchor: {} as HTMLButtonElement, t: translate, onOpen: vi.fn(), onClose: vi.fn(),
        onActivityChange: vi.fn(), updatePlugin: vi.fn(), openDesktopUpdate: vi.fn() }
      const bubble = renderToStaticMarkup(createElement(ArrivalBubble, { ...props, record }))
      const card = renderToStaticMarkup(createElement(NotificationItem, { ...props, record, index: 0, markRead: vi.fn(), onActivate: vi.fn() }))
      for (const html of [bubble, card]) {
        expect(html).toContain('data-notification-restart-reason=""')
        expect(html).toContain(zh.restartReasonNoHmr)
        expect(html).toContain('font-size:14px')
        expect(html).toContain('font-weight:600')
        expect(html).not.toContain('>更新</button>')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('气泡和卡片的主要操作按钮共用同一套原生主题样式', () => {
    vi.stubGlobal('document', { body: {} })
    try {
      const record = { id: 'plugin-update:a@2', source: 'plugin-update', title: '插件更新', message: 'a 有新版本',
        createdAt: 10, bubble: { persistent: true, pinned: true },
        action: { type: 'open-plugin' as const, packageName: 'a', update: { from: '1', to: '2' } } }
      const props = { anchor: {} as HTMLButtonElement, t: translate, onOpen: vi.fn(), onClose: vi.fn(),
        onActivityChange: vi.fn(), updatePlugin: vi.fn(), openDesktopUpdate: vi.fn() }
      const bubble = renderToStaticMarkup(createElement(ArrivalBubble, { ...props, record }))
      const card = renderToStaticMarkup(createElement(NotificationItem, { ...props, record, index: 0, markRead: vi.fn(), onActivate: vi.fn() }))
      for (const html of [bubble, card]) {
        const button = html.match(/<button[^>]*>更新<\/button>/)?.[0]
        expect(button).toContain('variant="primary"')
        expect(button).toContain('style="font-weight:500"')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('提问气泡渲染可选选项按钮，长描述单行省略并带完整 Tooltip', () => {
    const description = '春天万物复苏，气温回暖，适合出门看花和踏青，也适合来一次很长的说明文字。'
    const record = { id: 'pending:b:k', source: 'pending', title: '等待你回答', message: '会话 B', createdAt: 10,
      action: { type: 'open-session' as const, sessionId: 'b' },
      bubble: { question: { sessionId: 'b', key: 'k', questions: [{
        id: 'q1', question: '你最喜欢哪个季节？', header: '随选一个',
        options: [{ label: '春天', description }, { label: '夏天', description: '夏天阳光热烈' }],
      }] } } }
    vi.stubGlobal('document', { body: {} })
    try {
      const html = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(),
      }))
      expect(html).toContain('role="group"')
      expect(html).toContain('aria-label="选项"')
      expect(html).toContain('>前往会话</button>')
      expect(html).toContain('data-question-option="春天"')
      expect(html).toContain('aria-pressed="false"')
      expect(html).toContain('data-question-option-marker="number"')
      expect(html).toContain('data-notification-bubble-close=""')
      expect(html).toContain('aria-label="关闭气泡"')
      const springStart = html.indexOf('data-question-option="春天"')
      const springButton = html.slice(html.lastIndexOf('<button', springStart), html.indexOf('</button>', springStart))
      expect(springButton).toContain('>1</span>')
      expect(springButton).toContain('font-size:14px')
      expect(springButton).toContain('variant="outline"')
      expect(html).toContain('data-question-option-description')
      expect(html).toContain('text-overflow:ellipsis')
      expect(html).toContain('data-mock-tooltip="' + description + '"')
      const replyStart = html.indexOf('data-question-reply-input')
      const replyForm = html.slice(html.lastIndexOf('<form', replyStart), html.indexOf('</form>', replyStart))
      expect(replyForm).toContain('width:100%')
      expect(replyForm).toContain('display:grid')
      expect(replyForm).toContain('flex:1 1 0%')
      expect(replyForm).toContain('min-width:0')
      expect(replyForm).toContain('flex:none')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('提问气泡的多选选项使用复选框标记', () => {
    const record = { id: 'pending:b:k', source: 'pending', title: '等待你回答', message: '会话 B', createdAt: 10,
      action: { type: 'open-session' as const, sessionId: 'b' },
      bubble: { question: { sessionId: 'b', key: 'k', questions: [{
        id: 'q1', question: '你想带哪些东西？', multiSelect: true,
        options: [{ label: '雨伞' }, { label: 'suncream', description: '防晒霜' }],
      }] } } }
    vi.stubGlobal('document', { body: {} })
    try {
      const html = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(),
      }))
      expect(html).toContain('data-question-option-marker="checkbox"')
      expect(html).not.toContain('data-question-option-marker="number"')
      expect(html).toContain('aria-pressed="false"')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('项目记忆登记气泡使用复选目录和确认选中、取消，不显示自由文本回复框', () => {
    const record = { id: 'pending:a:registration', source: 'pending', title: '项目记忆范围登记', message: '会话 A', createdAt: 10,
      action: { type: 'open-session' as const, sessionId: 'a' },
      bubble: { question: { sessionId: 'a', key: 'registration', questions: [{
        id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID, question: '登记这些目录吗？', multiSelect: true,
        options: [{ label: 'packages/a' }, { label: 'packages/b' }],
      }] } } }
    vi.stubGlobal('document', { body: {} })
    try {
      const html = renderToStaticMarkup(createElement(ArrivalBubble, {
        anchor: {} as HTMLButtonElement, record, t: translate, onOpen: vi.fn(), onClose: vi.fn(), onActivityChange: vi.fn(),
        updatePlugin: vi.fn(), openDesktopUpdate: vi.fn(), answerQuestion: vi.fn(), cancelQuestion: vi.fn(),
      }))
      expect(html).toContain('登记子项目')
      expect(html).toContain('data-question-option-marker="checkbox"')
      expect(html).toContain('data-question-option="packages/a"')
      expect(html).toContain('登记所选目录')
      expect(html).toContain('取消')
      expect(html).not.toContain('data-question-reply-input')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('只有提问气泡时，铃铛不显示未读蓝点，也不展开通知中心卡片列表', () => {
    const center = createNotificationCenter()
    center.publishBubble({ id: 'pending:b:k', source: 'pending', title: '等待你回答', message: '会话 B', createdAt: 10, transient: true,
      bubble: { question: { sessionId: 'b', key: 'k', questions: [{ id: 'q1', question: '继续吗？' }] } } })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), t: translate,
    }))
    expect(html).toContain('data-notifications="false"')
    expect(html).not.toContain('data-plugin-notification-dot')
    expect(html).not.toContain('data-plugin-notification-center')
    expect(html).not.toContain('共 1 条通知')
  })

  it('九个目录共用一组操作，默认不勾选，不铺开模型理由或完整问句', () => {
    const directories = Array.from({ length: 9 }, (_, index) => ({
      id: 'q' + index, taskId: 't' + index, projectKey: 'alpha', projectName: '工作区', revision: 1,
      directoryName: 'tools-' + index, prompt: '是否保存独立项目记忆？', detail: 'This is a long model explanation.',
      options: [{ label: '登记', value: 'register' }, { label: '保留', value: 'keep' }, { label: '稍后', value: 'defer' }],
    }))
    const controller = createMemoryMaintenanceController({ initialQuestions: directories })
    const html = renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller, t: translate }))
    expect(html).toContain('9 项待确认')
    expect(html).toContain('已选 0 / 9')
    expect(html).toContain('全选目录')
    expect(html).toContain('tools-8')
    expect(html.match(/type="checkbox"/g)).toHaveLength(10)
    expect(html).not.toContain('checked=')
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(9)
    expect(html).not.toContain('This is a long model explanation.')
    expect(html).not.toContain('是否保存独立项目记忆？')
    expect(html.match(/data-memory-maintenance-directory-actions=/g)).toHaveLength(1)
    expect(html.match(/disabled=""/g)).toHaveLength(3)
    expect(html).toContain('登记所选')
    expect(html).toContain('不登记')
    expect(html).toContain('暂缓')
  })

  it('同名项目分组，普通通知单计，知识建议和自定义选项不混入目录清单', () => {
    const first = { id: 'q1', taskId: 't1', projectKey: 'a', projectName: 'docs', revision: 1,
      directoryName: 'app', prompt: '单独登记？', detail: null, options: [{ label: '登记', value: 'register' }, { label: '保留', value: 'keep' }] }
    const second = { ...first, id: 'q2', taskId: 't2', projectKey: 'b' }
    const custom = { ...first, id: 'q3', options: [...first.options, { label: '其他方式', value: 'other' }] }
    const review = { ...first, id: 'q4', prompt: '采纳建议？', options: [{ label: '接受', value: 'accept' }, { label: '保留', value: 'keep' }] }
    const controller = createMemoryMaintenanceController({ initialQuestions: [first, second, custom, review] })
    const center = createNotificationCenter()
    center.publish({ id: 'plugin-update:a', source: 'plugin-update', title: '消息', message: '更新', createdAt: 10 })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(), memoryMaintenance: controller, t: translate,
    }))
    expect(html).toContain('共 1 条通知')
    expect(html).toContain('清除普通通知')
    expect(html).toContain('4 项待确认')
    expect(html.match(/data-memory-maintenance-directory-actions=/g)).toHaveLength(2)
    expect(html.match(/type="checkbox"/g)).toHaveLength(2)
    expect(html).not.toContain('全选目录')
    expect(html).toContain('其他方式')
    expect(html).toContain('采纳建议？')
    expect(html).toContain('保留原样')
  })

  it('非目录问题保留问句与可展开的影响说明，暂缓可从铃铛恢复', () => {
    const first = { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要把 docs 单独保存吗？',
      detail: 'docs 有独立资料。', revision: 2, options: [
        { label: '登记为独立项目', value: 'register' }, { label: '保留原位置', value: 'keep' }, { label: '暂缓处理', value: 'defer' },
      ] }
    const second = { ...first, id: 'mq2', prompt: '另一个项目的问题？' }
    const controller = createMemoryMaintenanceController({ initialQuestions: [first, second] })
    controller.defer(second.id)
    const html = renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller, t: translate }))
    expect(html).toContain('data-memory-maintenance-notifications=""')
    expect(html).toContain('data-memory-maintenance-project="alpha"')
    expect(html).toContain('Alpha 项目')
    expect(html).toContain('data-memory-maintenance-impact=""')
    expect(html).toContain('影响：docs 有独立资料。')
    expect(html).toContain('data-memory-maintenance-option="register"')
    expect(html).toContain('aria-label="处理选项"')
    expect(html).toContain('留在铃铛里，稍后再处理。')
    expect(html).toContain('已暂缓（1）')
    expect(html).toContain('data-memory-maintenance-deferred-question="mq2"')
    expect(html).toContain('重新查看')
    expect(html).not.toContain('data-question-option=')
    expect(html).not.toContain('data-question-reply-input')
    expect(html).not.toContain('data-notification-arrival-bubble')
  })

  it('持久维护问题的加载和提交错误在主区域用 alert 显示，不写入通知中心历史', async () => {
    const initial = { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要登记吗？', detail: null,
      revision: 1, options: [{ label: '登记', value: 'register' }] }
    const api = { list: vi.fn(async () => { throw new Error('无法读取') }), answer: vi.fn(async () => { throw new Error('网络失败') }) }
    const controller = createMemoryMaintenanceController({ api, initialQuestions: [initial] })
    await controller.refresh()
    expect(renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller, t: translate })))
      .toContain('data-memory-maintenance-load-error')
    await controller.answer(initial, 'register')
    const html = renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller, t: translate }))
    expect(html).toContain('data-memory-maintenance-error=""')
    expect(html).toContain('提交失败：网络失败')
    expect(html).toContain('role="alert"')
    const center = createNotificationCenter()
    expect(center.getSnapshot()).toEqual([])
  })

  it('只有持久维护待确认时，铃铛也显示蓝点和可用的通知中心入口', () => {
    const controller = createMemoryMaintenanceController({ initialQuestions: [
      { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要登记吗？', detail: null, revision: 1,
        options: [{ label: '登记', value: 'register' }, { label: '保留', value: 'keep' }] },
    ] })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(),
      memoryMaintenance: controller, t: translate,
    }))
    expect(html).toContain('data-notifications="true"')
    expect(html).toContain('data-plugin-notification-dot=""')
    expect(html).toContain('aria-label="通知，1 条未读"')
    expect(html).toContain('data-plugin-notification-center=""')
    expect(html).toContain('data-memory-maintenance-notifications=""')
    expect(html).toContain('Alpha 项目')
    expect(html).toContain('1 项待确认')
    expect(html).not.toContain('共 1 条通知')
    expect(html).not.toContain('全部清除')
  })

  it('维护问题包含 accept 选项时显示本地化的按建议处理与描述，并保留详情换行', () => {
    const controller = createMemoryMaintenanceController({ initialQuestions: [
      { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要按建议处理吗？',
        detail: '第一条建议\n第二条建议', revision: 1, options: [{ label: '按全部建议处理', value: 'accept' }, { label: '保留原样', value: 'keep' }] },
    ] })
    const html = renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller, t: translate }))
    expect(html).toContain('data-memory-maintenance-option="accept"')
    expect(html).toContain('按建议处理')
    expect(html).not.toContain('按全部建议处理')
    expect(html).toContain('按上方建议处理相关记忆，原记录会保留以便追溯。')
    expect(html).toContain('第一条建议\n第二条建议')
    expect(html).toContain('white-space:pre-wrap')
  })

  it('只有暂缓的维护问题时仍保留铃铛入口，但不显示未读蓝点', () => {
    const controller = createMemoryMaintenanceController({ initialQuestions: [
      { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要登记吗？', detail: null, revision: 1,
        options: [{ label: '登记', value: 'register' }, { label: '暂缓处理', value: 'defer' }] },
    ] })
    controller.defer('mq1')
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(),
      memoryMaintenance: controller, t: translate,
    }))
    expect(html).toContain('data-notifications="true"')
    expect(html).not.toContain('data-plugin-notification-dot')
    expect(html).not.toContain('条未读')
    expect(html).toContain('aria-label="通知"')
  })

  it('首次读取维护问题时显示读取反馈，读取完没有待办后不保留铃铛入口', async () => {
    const pending = createMemoryMaintenanceController({ api: { list: () => new Promise<never>(() => {}), answer: vi.fn() } })
    void pending.refresh()
    const loadingHtml = renderToStaticMarkup(createElement(MemoryMaintenanceNotifications, { controller: pending, t: translate }))
    expect(loadingHtml).toContain('data-memory-maintenance-loading=""')
    expect(loadingHtml).toContain('正在读取待确认问题…')
    pending.dispose()

    const empty = createMemoryMaintenanceController({ api: { list: vi.fn(async () => []), answer: vi.fn() } })
    await empty.refresh()
    const emptyHtml = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: vi.fn(), openSession: vi.fn(), updatePlugin: vi.fn(),
      memoryMaintenance: empty, t: translate,
    }))
    expect(emptyHtml).toContain('data-notifications="false"')
    expect(emptyHtml).not.toContain('data-plugin-notification-center')
    expect(emptyHtml).not.toContain('data-plugin-notification-dot')
  })
})
