import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  ICON_REGULAR_STROKE: 1,
  IconDownloadOutlineRegular: () => null,
  Menu: ({ anchor, children }: { anchor: ReactNode; children?: ReactNode }) =>
    createElement('div', { 'data-mock-menu': '' }, anchor, children),
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))

import { NotificationBell } from '../src/client/notifications/NotificationBell.tsx'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { zh } from '../src/client/notifications/locales.ts'

const translate = (key: keyof typeof zh, params: Record<string, string> = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), zh[key]) as never

describe('notification bell', () => {
  it('shows only 暂无通知 in the empty notification stream and no update-check controls', () => {
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center: createNotificationCenter(), openBundle: () => undefined, t: translate,
    }))
    expect(html).toContain('暂无通知')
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
      wide: true, center, openBundle: () => undefined, t: translate,
    }))
    expect(html).toContain('data-plugin-notification-dot=""')
    expect(html).toContain('aria-label="通知，1 条通知"')
    expect(html).toContain('通知中心')
    expect(html).toContain('插件更新')
    expect(html).toContain('工具 有新版本')
    expect(html).toContain('全部清除')
    expect(html).not.toContain('立即检查')
  })

  it('renders a newest-first message stream that can hold unrelated notification sources', () => {
    const center = createNotificationCenter()
    center.publish({ id: 'older', source: 'plugin-update', title: '旧通知', message: 'old', createdAt: 10 })
    center.publish({ id: 'newer', source: 'other', title: '新通知', message: 'new', createdAt: 20 })
    const html = renderToStaticMarkup(createElement(NotificationBell, {
      wide: true, center, openBundle: () => undefined, t: translate,
    }))
    expect(html.indexOf('新通知')).toBeLessThan(html.indexOf('旧通知'))
    expect(html).toContain('共 2 条通知')
    expect(html).toContain('role="status" aria-live="polite"')
  })

  it('keeps separate shell and clapper pivots at the host button sizes in both layouts', () => {
    for (const wide of [true, false]) {
      const html = renderToStaticMarkup(createElement(NotificationBell, {
        wide, center: createNotificationCenter(), openBundle: () => undefined, t: translate,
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
})
