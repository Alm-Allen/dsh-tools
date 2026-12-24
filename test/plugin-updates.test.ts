import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_UPDATE_CHECK_INTERVAL_MS,
  createPluginUpdateMonitor,
  selectPluginUpdate,
  type PluginUpdateBundle,
  type PluginUpdateRemote,
  type PluginUpdateVersion,
  type PluginUpdateVersionList,
} from '../src/client/plugin-updates/monitor.ts'

const stable = (version: string, extra: Partial<PluginUpdateVersion> = {}): PluginUpdateVersion => ({
  version, bundle: true, prerelease: false, ...extra,
})

describe('plugin update candidate', () => {
  it('picks the newest installable stable version and skips ineligible versions', () => {
    const list: PluginUpdateVersionList = {
      status: 'listed', installed: '1.0.0',
      versions: [
        stable('3.0.0', { prerelease: true }),
        stable('2.5.0', { deprecated: 'broken' }),
        stable('2.4.0', { bundle: false }),
        stable('2.3.0', { incompatible: { name: '@scope/a' } }),
        stable('2.2.0'),
        stable('2.1.0'),
      ],
    }
    expect(selectPluginUpdate(list)?.version).toBe('2.2.0')
    expect(selectPluginUpdate({ status: 'refused', problem: 'network', reason: 'offline' })).toBeUndefined()
  })
})

describe('plugin update monitor', () => {
  afterEach(() => { vi.useRealTimers() })

  it('默认每 10 分钟扫描一次插件更新', () => {
    expect(PLUGIN_UPDATE_CHECK_INTERVAL_MS).toBe(10 * 60 * 1000)
  })

  it('reports registry bundles with an eligible update and ignores other bundles', async () => {
    const bundles: readonly PluginUpdateBundle[] = [
      { name: '@scope/a', installed: true, version: '1.0.0', update: 'registry' },
      { name: '@scope/b', installed: true, version: '1.0.0', update: 'git' },
      { name: '@scope/c', installed: false, version: '1.0.0', update: 'registry' },
    ]
    const listVersions = vi.fn(async (name: string) => ({
      ok: true,
      value: { status: 'listed' as const, installed: '1.0.0', versions: [stable('1.1.0')] },
    }))
    const remote: PluginUpdateRemote = { listBundles: async () => ({ ok: true, value: bundles }), listVersions }
    const monitor = createPluginUpdateMonitor({ getRemote: () => remote, now: () => 1234 })
    const changes: string[] = []
    monitor.subscribe(() => { changes.push(monitor.getSnapshot().phase) })

    await monitor.checkNow()

    expect(listVersions).toHaveBeenCalledTimes(1)
    expect(listVersions).toHaveBeenCalledWith('@scope/a', {})
    expect(monitor.getSnapshot()).toEqual({
      phase: 'ready', updates: [{ name: '@scope/a', installedVersion: '1.0.0', latestVersion: '1.1.0' }],
      checkedAt: 1234, error: null,
    })
    expect(changes).toEqual(['checking', 'ready'])
  })

  it('keeps previous notifications when the next check fails', async () => {
    let online = true
    const listVersions = async (): Promise<{ ok: true; value: PluginUpdateVersionList }> => ({
      ok: true, value: { status: 'listed', installed: '1.0.0', versions: [stable('1.1.0')] },
    })
    const remote: PluginUpdateRemote = {
      listBundles: async () => online
        ? { ok: true, value: [{ name: '@scope/a', installed: true, version: '1.0.0', update: 'registry' }] }
        : { ok: false, error: { message: 'offline' } },
      listVersions,
    }
    const monitor = createPluginUpdateMonitor({ getRemote: () => remote, now: () => 100 })
    await monitor.checkNow()
    online = false
    await monitor.checkNow()
    expect(monitor.getSnapshot().phase).toBe('failed')
    expect(monitor.getSnapshot().error).toBe('offline')
    expect(monitor.getSnapshot().updates).toEqual([{ name: '@scope/a', installedVersion: '1.0.0', latestVersion: '1.1.0' }])
    expect(monitor.getSnapshot().checkedAt).toBe(100)
  })

  it('treats a refused version lookup as failure and keeps previous notifications', async () => {
    let refused = false
    let tick = 0
    const remote: PluginUpdateRemote = {
      listBundles: async () => ({ ok: true, value: [{ name: '@scope/a', installed: true, version: '1.0.0', update: 'registry' }] }),
      listVersions: async () => refused
        ? { ok: true, value: { status: 'refused', problem: 'network', reason: 'registry unavailable' } }
        : { ok: true, value: { status: 'listed', installed: '1.0.0', versions: [stable('1.1.0')] } },
    }
    const monitor = createPluginUpdateMonitor({ getRemote: () => remote, now: () => ++tick })
    await monitor.checkNow()
    expect(monitor.getSnapshot().checkedAt).toBe(1)
    refused = true
    await monitor.checkNow()
    expect(monitor.getSnapshot()).toMatchObject({
      phase: 'failed', error: 'registry unavailable', checkedAt: 1,
      updates: [{ name: '@scope/a', installedVersion: '1.0.0', latestVersion: '1.1.0' }],
    })
  })

  it('checks immediately on start, repeats at the interval, and stops cleanly', async () => {
    vi.useFakeTimers()
    const listBundles = vi.fn(async () => ({ ok: true, value: [] as PluginUpdateBundle[] }))
    const monitor = createPluginUpdateMonitor({
      getRemote: () => ({ listBundles, listVersions: async () => ({ ok: true, value: { status: 'refused', problem: 'not-updatable', reason: '' } }) }),
      intervalMs: 60_000,
    })

    const stop = monitor.start()
    expect(listBundles).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(listBundles).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(listBundles).toHaveBeenCalledTimes(2)

    stop()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(listBundles).toHaveBeenCalledTimes(2)
  })
})
