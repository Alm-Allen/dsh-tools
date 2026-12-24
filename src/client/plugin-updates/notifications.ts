import { isPendingUpdateNotification, type NotificationCenter, type NotificationInput, type NotificationRecord, type PluginRestartReason } from '../notifications/center.ts'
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
      bubble: { persistent: true, pinned: true },
      action: { type: 'open-plugin', packageName: update.name, update: { from: update.installedVersion, to: update.latestVersion } },
    }))
    // 只有整轮检查成功，才能确定旧版本已安装、被替代或不再可用
    const existing = new Map(center.getSnapshot().map(item => [item.id, item]))
    const currentIds = new Set(items.map(item => item.id))
    for (const record of existing.values()) {
      if (record.source === 'plugin-update' && record.action?.type === 'open-plugin'
        && record.action.update !== undefined && record.action.restart === undefined && !currentIds.has(record.id)) {
        center.dismiss(record.id)
      }
    }
    for (const item of items) {
      const old = existing.get(item.id)
      if (old?.source !== 'plugin-update' || old.action?.type !== 'open-plugin' || item.action?.type !== 'open-plugin' || old.action.restart !== undefined) continue
      if (!old.action.update && old.title !== item.title) continue
      if (old.action.update?.from !== item.action.update?.from || !old.bubble?.pinned || !old.bubble.persistent) {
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
  restartReason?: PluginRestartReason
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
  return async (record: NotificationRecord, onBubbleUpdated?: (message: string) => void): Promise<void> => {
    const action = record.action
    if (action?.type !== 'open-plugin' || !action.update) return
    const { packageName: name, update: { from, to } } = action
    // 已读会换掉卡片快照，但不会换掉本次确认的操作。清空或替换操作后则不能继续。
    const isCurrent = () => center.getSnapshot().some(item => item.id === record.id && item.action === action)
    if (record.id !== `plugin-update:${name}@${to}` || !isCurrent()) return
    const finish = (key: NotificationLocaleKey, restartReason?: PluginRestartReason) => {
      if (!isCurrent()) return
      if (key === 'restart') {
        // 已安装但本进程仍运行旧模块，不能按成功提示后删除；transient 让真正重启后的新页面不再读到旧提示
        center.replace({
          id: record.id, source: record.source, title: t('restart'),
          message: t('restartMessage', { name, version: to }),
          action: { type: 'open-plugin', packageName: name, restart: { version: to, ...(restartReason === undefined ? {} : { reason: restartReason }) } },
          bubble: { persistent: true, pinned: true },
          transient: true,
        })
        return
      }
      const success = key === 'updated'
      const pending = !success && key !== 'updateStale'
      if (!pending && onBubbleUpdated) {
        center.dismiss(record.id)
        onBubbleUpdated(`${name} · ${t(key)}`)
        return
      }
      center.replace({
        id: record.id, source: record.source, title: t(key), message: `${name} · ${from} → ${to}`,
        action: pending ? action : { type: 'open-plugin', packageName: name },
        ...(pending && { bubble: { persistent: true, pinned: true } }),
      })
    }
    if (busy === record.id) return
    if (busy) return finish('updateBusy')
    busy = record.id
    try {
      const manager = getRemote()
      if (!manager) return finish('updateFailed')
      // 持久化的卡片不代表当前仍可更新，版本、来源及兼容性必须由宿主重新确认
      const answer = await manager.listVersions(name, {})
      const list = answer.value
      if (!answer.ok || !list || list.status !== 'listed') return finish('updateFailed')
      if (!isCurrent()) return
      if (list.installed === to || selectPluginUpdate(list)?.version !== to) return finish('updateStale')
      if (list.installed !== from) {
        // 目标版本仍可用，但用户确认的起始版本已变化，展示新版本对并等待再次确认。
        return center.replace({
          id: record.id, source: record.source, title: t('updateStale'), message: `${name} · ${list.installed} → ${to}`,
          action: { ...action, update: { from: list.installed, to } }, bubble: { persistent: true, pinned: true },
        })
      }
      const update = await manager.updateBundle(name, to, { registry: list.registry, requestId: crypto.randomUUID() })
      const outcome = update.value
      if (!update.ok || !outcome) return finish('updateFailed')
      const { result, restore } = outcome
      if (restore && restore.application !== 'applied' && restore.application !== 'restart-required') return finish('restoreFailed')
      if (result.pendingBuilds?.length) return finish('updatePending')
      if (outcome.step !== 'install' || outcome.from !== from || outcome.to !== to || restore) return finish('updateFailed')
      if (result.application === 'applied') return finish('updated')
      if (result.application === 'restart-required') return finish('restart', result.restartReason)
      finish('updateFailed')
    } catch {
      finish('updateFailed')
    } finally {
      busy = undefined
    }
  }
}
