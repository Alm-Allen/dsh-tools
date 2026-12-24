import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { desktopUpdateBubbleAction, installDesktopUpdateNotifications, type DesktopUpdateBridge, type DesktopUpdatePresentation } from '../src/client/notifications/desktop-updates.ts'
import { zh } from '../src/client/notifications/locales.ts'

const translate = (key: keyof typeof zh, params: Record<string, string> = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), zh[key]) as never

afterEach(() => { vi.unstubAllGlobals() })

describe('DSH desktop update notifications', () => {
  it('将桌面更新状态持续更新为同一条常驻通知，空闲时移除', async () => {
    const center = createNotificationCenter()
    let listener: ((state: DesktopUpdatePresentation) => void) | undefined
    const bridge: DesktopUpdateBridge = {
      status: vi.fn(async () => ({ phase: 'available', version: '0.4.0' }) as DesktopUpdatePresentation),
      open: vi.fn(async () => {}),
      subscribe: vi.fn(callback => { listener = callback; return () => { listener = undefined } }),
    }
    const stop = installDesktopUpdateNotifications(center, translate, bridge)
    await Promise.resolve()
    expect(center.getSnapshot()).toMatchObject([{
      id: 'desktop-update:0.4.0', source: 'desktop-update', title: zh.desktopUpdateTitle,
      message: 'DSH 新版本 0.4.0 已可用',
      action: { type: 'desktop-update', phase: 'available' }, bubble: { persistent: true, pinned: true },
    }])
    listener?.({ phase: 'downloading', version: '0.4.0', percent: 42.9 })
    expect(center.getSnapshot()).toHaveLength(1)
    expect(center.getSnapshot()[0].message).not.toContain('%')
    expect(center.getSnapshot()[0].action).toEqual({ type: 'desktop-update', phase: 'downloading', percent: 42.9 })
    listener?.({ phase: 'downloading', version: '0.4.0', percent: 130 })
    expect(center.getSnapshot()[0].action).toMatchObject({ percent: 100 })
    listener?.({ phase: 'downloading', version: '0.4.0' })
    expect(center.getSnapshot()[0].action).not.toHaveProperty('percent')
    listener?.({ phase: 'ready', version: '0.4.0' })
    expect(center.getSnapshot()[0].action).toEqual({ type: 'desktop-update', phase: 'ready' })
    expect(desktopUpdateBubbleAction('available', translate)).toBe('更新')
    expect(desktopUpdateBubbleAction('ready', translate)).toBe('安装并重启')
    expect(desktopUpdateBubbleAction('verifying', translate)).toBeUndefined()
    listener?.({ phase: 'idle' })
    expect(center.getSnapshot()).toEqual([])
    stop()
    listener?.({ phase: 'available', version: '0.4.0' })
    expect(center.getSnapshot()).toEqual([])
  })

  it('启动时较晚返回的初始状态不覆盖实时下载进度', async () => {
    const center = createNotificationCenter()
    const stop = installDesktopUpdateNotifications(center, translate, {
      status: async () => ({ phase: 'available', version: '0.4.1' }),
      open: async () => {},
      subscribe: listener => {
        listener({ phase: 'downloading', version: '0.4.1', percent: 40 })
        return () => {}
      },
    })
    await Promise.resolve()
    expect(center.getSnapshot()[0].action).toMatchObject({ phase: 'downloading', percent: 40 })
    stop()
  })

  it('DSH 更新记录不可被全部清除，旧版关闭标记在同步时失效', async () => {
    const center = createNotificationCenter()
    let listener: ((state: DesktopUpdatePresentation) => void) | undefined
    const bridge: DesktopUpdateBridge = {
      status: async () => ({ phase: 'available', version: '0.4.1' }),
      open: async () => {},
      subscribe: callback => { listener = callback; return () => undefined },
    }
    const stop = installDesktopUpdateNotifications(center, translate, bridge)
    await Promise.resolve()
    const record = center.getSnapshot()[0]
    expect(record.bubble).toMatchObject({ persistent: true, pinned: true })
    center.replace({ ...record, bubbleDismissed: true })
    listener?.({ phase: 'downloading', version: '0.4.1', percent: 10 })
    expect(center.getSnapshot()[0].bubbleDismissed).toBe(false)
    center.clearAll()
    expect(center.getSnapshot()).toHaveLength(1)
    stop()
  })
})
