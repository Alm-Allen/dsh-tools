import { describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { createPluginUpdater, type PluginManagerRemote } from '../src/client/plugin-updates/notifications.ts'

function setup() {
  const center = createNotificationCenter()
  center.publish({
    id: 'plugin-update:a@2.0.0', source: 'plugin-update', title: '更新', message: 'a',
    action: { type: 'open-plugin', packageName: 'a', update: { from: '1.0.0', to: '2.0.0' } },
  })
  const version = { version: '2.0.0', bundle: true, prerelease: false }
  const listVersions = vi.fn<PluginManagerRemote['listVersions']>().mockResolvedValue({ ok: true, value: {
    status: 'listed', registry: 'https://example.org/', installed: '1.0.0', versions: [version],
  } })
  const updateBundle = vi.fn<PluginManagerRemote['updateBundle']>().mockResolvedValue({ ok: true, value: {
    from: '1.0.0', to: '2.0.0', step: 'install', result: { application: 'applied' },
  } })
  const update = createPluginUpdater(() => ({ listBundles: vi.fn(), listVersions, updateBundle }), center, key => key)
  return { center, update, listVersions, updateBundle, version, card: center.getSnapshot()[0] }
}

describe('插件更新卡片', () => {
  it('复查版本并沿用宿主返回的注册表，不批准脚本，重复点击只提交一次', async () => {
    const { center, update, updateBundle, card } = setup()
    await Promise.all([update(card), update(card)])
    expect(updateBundle).toHaveBeenCalledTimes(1)
    expect(updateBundle).toHaveBeenCalledWith('a', '2.0.0', { registry: 'https://example.org/', requestId: expect.any(String) })
    expect(center.getSnapshot()[0].title).toBe('updated')
    expect(center.getSnapshot()[0].action).toEqual({ type: 'open-plugin', packageName: 'a' })
  })

  it('气泡操作成功后只提示结果，不留成功卡片；更新前不能清除', async () => {
    const { center, update, card } = setup()
    const feedback = vi.fn()
    const promise = update(card, feedback)
    center.clearAll()
    expect(center.getSnapshot()).toHaveLength(1)
    await promise
    expect(feedback).toHaveBeenCalledWith('a · updated')
    expect(center.getSnapshot()).toEqual([])
  })

  it('版本校验中读过卡片仍能完成更新，更新结果保留已读', async () => {
    const { center, update, updateBundle, card } = setup()
    const pending = update(card)
    center.markRead(card.id)
    await pending
    expect(updateBundle).toHaveBeenCalledOnce()
    expect(center.getSnapshot()[0]).toMatchObject({ title: 'updated', read: true })
  })

  it('已装版本变化时保留仍可用的目标版本，等待重新确认', async () => {
    const { center, update, listVersions, updateBundle, version, card } = setup()
    listVersions.mockResolvedValue({ ok: true, value: { status: 'listed', installed: '1.2.0', versions: [version] } })
    await update(card, vi.fn())
    center.clearAll()
    expect(updateBundle).not.toHaveBeenCalled()
    const current = center.getSnapshot()[0]
    expect(current).toMatchObject({ title: 'updateStale', action: { update: { from: '1.2.0', to: '2.0.0' } } })
    await update(card)
    expect(updateBundle).not.toHaveBeenCalled()
    await update(current)
    expect(updateBundle).toHaveBeenCalledOnce()
  })

  it('不更新已过期、不兼容或已被撤回的卡片', async () => {
    for (const reason of ['stale', 'incompatible', 'cleared']) {
      const { center, update, listVersions, updateBundle, card, version } = setup()
      listVersions.mockResolvedValueOnce({ ok: true, value: { status: 'listed', installed: reason === 'stale' ? '1.2.0' : '1.0.0',
        versions: [{ ...version, incompatible: reason === 'incompatible' ? {} : undefined }],
      } })
      const promise = update(card)
      if (reason === 'cleared') center.dismiss(card.id)
      await promise
      expect(updateBundle).not.toHaveBeenCalled()
      if (reason === 'cleared') expect(center.getSnapshot()).toHaveLength(0)
      else expect(center.getSnapshot()[0].title).toBe('updateStale')
    }
  })

  it.each([
    ['failed', 'updateFailed'], ['overridden', 'updateFailed'], ['cancelled', 'updateFailed'],
  ] as const)('区分宿主状态 %s', async (application, title) => {
    const { center, update, updateBundle, card } = setup()
    updateBundle.mockResolvedValueOnce({ ok: true, value: { from: '1.0.0', to: '2.0.0', step: 'install', result: { application } } })
    await update(card)
    expect(center.getSnapshot()[0].title).toBe(title)
    center.clearAll()
    expect(center.getSnapshot()[0].action).toEqual(card.action)
  })

  it('restart-required 保留持久重启提示和 DSH 给出的原因，不冒充更新成功', async () => {
    const { center, update, updateBundle, card } = setup()
    const feedback = vi.fn()
    updateBundle.mockResolvedValueOnce({ ok: true, value: {
      from: '1.0.0', to: '2.0.0', step: 'install',
      result: { application: 'restart-required', restartReason: 'no-hmr' },
    } })
    await update(card, feedback)
    expect(feedback).not.toHaveBeenCalled()
    const [restart] = center.getSnapshot()
    expect(restart).toMatchObject({
      id: card.id, source: 'plugin-update', title: 'restart', message: 'restartMessage',
      bubble: { persistent: true, pinned: true }, transient: true,
      action: { type: 'open-plugin', packageName: 'a', restart: { version: '2.0.0', reason: 'no-hmr' } },
    })
    expect(restart.action).not.toHaveProperty('update')
    center.clearAll()
    expect(center.getSnapshot()).toHaveLength(1)
  })

  it('构建脚本等待授权时不自动重试', async () => {
    const { center, update, updateBundle, card } = setup()
    updateBundle.mockResolvedValueOnce({ ok: true, value: {
      from: '1.0.0', to: '2.0.0', step: 'install', result: { application: 'failed', pendingBuilds: ['native'] },
      restore: { application: 'applied' },
    } })
    await update(card)
    expect(center.getSnapshot()[0].title).toBe('updatePending')
    expect(updateBundle).toHaveBeenCalledTimes(1)
  })
})
