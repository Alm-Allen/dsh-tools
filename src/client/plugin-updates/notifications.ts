import type { NotificationCenter, NotificationInput } from '../notifications/center.ts'
import type { NotificationLocaleKey } from '../notifications/locales.ts'
import type { PluginUpdateMonitor } from './monitor.ts'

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
    center.publish(...state.updates.map((update): NotificationInput => ({
      id: `plugin-update:${update.name}@${update.latestVersion}`,
      source: 'plugin-update',
      title: t('updateNotificationTitle'),
      message: t('updateNotificationMessage', {
        name: update.name, installed: update.installedVersion, latest: update.latestVersion,
      }),
      createdAt,
      action: { type: 'open-plugin', packageName: update.name },
    })))
  }
  const unsubscribe = monitor.subscribe(publishCurrent)
  publishCurrent()
  return unsubscribe
}
