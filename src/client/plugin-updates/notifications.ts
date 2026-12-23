import type { NotificationCenter, NotificationInput, NotificationRecord } from '../notifications/center.ts'
import type { NotificationLocaleKey } from '../notifications/locales.ts'
import { selectPluginUpdate, type PluginUpdateMonitor, type PluginUpdateRemote, type PluginUpdateRemoteAnswer } from './monitor.ts'

export type PluginUpdateNotificationTranslate = (
  key: NotificationLocaleKey,
  params?: Record<string, string>,
) => string

/** Feed each newly discovered plugin update into the general notification stream. */
export function installPluginUpdateNotifications(
  monitor: PluginUpdateMonitor,
  center: NotificationCenter,
  t: PluginUpdateNotificationTranslate,
): () => void {
  const publishCurrent = (): void => {
    const state = monitor.getSnapshot()
    if (state.phase !== 'ready') return
    const createdAt = state.checkedAt ?? Date.now()
    const items = state.updates.map((update): NotificationInput => ({
      id: `plugin-update:${update.name}@${update.latestVersion}`,
      source: 'plugin-update',
      title: t('updateNotificationTitle'),
      message: t('updateNotificationMessage', {
        name: update.name, installed: update.installedVersion, latest: update.latestVersion,
      }),
      createdAt,
      bubble: { persistent: true },
      action: { type: 'open-plugin', packageName: update.name, update: { from: update.installedVersion, to: update.latestVersion } },
    }))
    // 为旧版保存的更新提醒补上按钮，保留原时间，不改写已经处理过的结果。
    const existing = new Map(center.getSnapshot().map(item => [item.id, item]))
    for (const item of items) {
      const old = existing.get(item.id)
      if (old?.source === 'plugin-update' && old.title === item.title && old.action?.type === 'open-plugin'
        && (!old.action.update || old.bubble?.persistent !== true)) {
        center.replace(item)
      }
    }
    center.publish(...items)
  }
  const unsubscribe = monitor.subscribe(publishCurrent)
  publishCurrent()
  return unsubscribe
}

interface ChangeResult {
  application: 'applied' | 'restart-required' | 'overridden' | 'failed' | 'cancelled'
  pendingBuilds?: readonly string[]
}

export interface PluginManagerRemote extends PluginUpdateRemote {
  updateBundle(name: string, version: string, options: { registry?: string | null; requestId: string }): Promise<PluginUpdateRemoteAnswer<{
    step: 'check' | 'remove' | 'install'
    from: string
    to: string
    result: ChangeResult
    restore?: ChangeResult
  }>>
}

export function createPluginUpdater(
  getRemote: () => PluginManagerRemote | undefined,
  center: NotificationCenter,
  t: PluginUpdateNotificationTranslate,
) {
  let busy: string | undefined
  return async (record: NotificationRecord): Promise<void> => {
    const action = record.action
    if (action?.type !== 'open-plugin' || !action.update) return
    const { packageName: name, update: { from, to } } = action
    // 已读会换掉卡片快照，但不会换掉本次确认的操作。清空或替换操作后则不能继续。
    const isCurrent = () => center.getSnapshot().some(item => item.id === record.id && item.action === action)
    if (record.id !== `plugin-update:${name}@${to}` || !isCurrent()) return
    const finish = (key: NotificationLocaleKey, retry = false) => {
      if (!isCurrent()) return
      center.replace({
        ...record, title: t(key), message: `${name} · ${from} → ${to}`,
        action: retry ? action : { type: 'open-plugin', packageName: name },
      })
    }
    if (busy === record.id) return
    if (busy) return finish('updateBusy', true)
    busy = record.id
    try {
      const manager = getRemote()
      if (!manager) return finish('updateFailed', true)
      // 持久化的卡片不代表当前仍可更新，版本、来源及兼容性必须由宿主重新确认
      const answer = await manager.listVersions(name, {})
      const list = answer.value
      if (!answer.ok || !list || list.status !== 'listed') return finish('updateFailed', true)
      if (list.installed !== from || selectPluginUpdate(list)?.version !== to) return finish('updateStale')
      if (!isCurrent()) return
      const update = await manager.updateBundle(name, to, { registry: list.registry, requestId: crypto.randomUUID() })
      const outcome = update.value
      if (!update.ok || !outcome) return finish('updateFailed')
      const { result, restore } = outcome
      if (restore && restore.application !== 'applied' && restore.application !== 'restart-required') return finish('restoreFailed')
      if (result.pendingBuilds?.length) return finish('updatePending')
      if (outcome.step !== 'install' || outcome.from !== from || outcome.to !== to || restore) return finish('updateFailed')
      if (result.application === 'applied') return finish('updated')
      if (result.application === 'restart-required') return finish('restart')
      finish('updateFailed')
    } catch {
      finish('updateFailed')
    } finally {
      busy = undefined
    }
  }
}
