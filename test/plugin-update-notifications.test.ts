import { describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { installPluginUpdateNotifications } from '../src/client/plugin-updates/notifications.ts'
import { createPluginUpdateMonitor, type PluginUpdateRemote } from '../src/client/plugin-updates/monitor.ts'

const translate = (key: string, params: Record<string, string> = {}) => {
  if (key === 'updateNotificationTitle') return 'Plugin update'
  if (key === 'updateNotificationMessage') return `${params.name} has an update available: ${params.installed} → ${params.latest}`
  return key
}

describe('plugin update notification publisher', () => {
  it('delivers all updates from a check together and stops delivering after disposal', async () => {
    const remote: PluginUpdateRemote = {
      listBundles: async () => ({ ok: true, value: ['a', 'b'].map(name => ({
        name, installed: true, version: '1.0.0', update: 'registry' as const,
      })) }),
      listVersions: async () => ({ ok: true, value: {
        status: 'listed', installed: '1.0.0', versions: [{ version: '1.1.0', bundle: true, prerelease: false }],
      } }),
    }
    const monitor = createPluginUpdateMonitor({ getRemote: () => remote })
    const center = createNotificationCenter()
    const listener = vi.fn()
    center.subscribe(listener)
    const stop = installPluginUpdateNotifications(monitor, center, translate)
    await monitor.checkNow()
    expect(center.getSnapshot()).toHaveLength(2)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    center.clearAll()
    await monitor.checkNow()
    expect(center.getSnapshot()).toEqual([])
  })

  it('给原有提醒补上更新按钮，不改动时间或覆盖后续操作结果', async () => {
    const center = createNotificationCenter()
    const old = { id: 'plugin-update:a@2', source: 'plugin-update', title: 'Plugin update', message: 'a', createdAt: 12,
      action: { type: 'open-plugin' as const, packageName: 'a' } }
    center.publish(old)
    const monitor = createPluginUpdateMonitor({ getRemote: () => ({
      listBundles: async () => ({ ok: true, value: [{ name: 'a', installed: true, version: '1', update: 'registry' }] }),
      listVersions: async () => ({ ok: true, value: { status: 'listed', installed: '1',
        versions: [{ version: '2', bundle: true, prerelease: false }] } }),
    }) })
    const stop = installPluginUpdateNotifications(monitor, center, translate)
    await monitor.checkNow()
    expect(center.getSnapshot()).toMatchObject([{ createdAt: 12, bubble: { persistent: true }, action: { update: { from: '1', to: '2' } } }])
    center.replace({ ...old, title: '已更新' })
    await monitor.checkNow()
    expect(center.getSnapshot()).toEqual([{ ...old, title: '已更新' }])
    stop()
  })

  it('adds one stream item per update and does not duplicate it on later checks', async () => {
    const remote: PluginUpdateRemote = {
      listBundles: async () => ({ ok: true, value: [{ name: '@scope/a', installed: true, version: '1.0.0', update: 'registry' }] }),
      listVersions: async () => ({ ok: true, value: {
        status: 'listed', installed: '1.0.0',
        versions: [{ version: '1.1.0', bundle: true, prerelease: false }],
      } }),
    }
    const monitor = createPluginUpdateMonitor({ getRemote: () => remote, now: () => 1234 })
    const center = createNotificationCenter()
    const stop = installPluginUpdateNotifications(monitor, center, translate as never)
    await monitor.checkNow()
    await monitor.checkNow()
    expect(center.getSnapshot()).toEqual([{
      id: 'plugin-update:@scope/a@1.1.0', source: 'plugin-update', title: 'Plugin update',
      message: '@scope/a has an update available: 1.0.0 → 1.1.0', createdAt: 1234,
      bubble: { persistent: true },
      action: { type: 'open-plugin', packageName: '@scope/a', update: { from: '1.0.0', to: '1.1.0' } },
    }])
    stop()
  })
})
