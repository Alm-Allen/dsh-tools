import type { PluginRestartReason } from './center.ts'
import type { NotificationLocaleKey } from './locales.ts'

const pluginRestartReasonKeys = {
  'no-hmr': 'restartReasonNoHmr',
  'package-moved': 'restartReasonPackageMoved',
  'host-module': 'restartReasonHostModule',
  'unmanaged-plugin': 'restartReasonUnmanagedPlugin',
  'module-comparison': 'restartReasonModuleComparison',
} satisfies Record<PluginRestartReason, NotificationLocaleKey>

export function pluginRestartReasonKey(reason: PluginRestartReason | undefined): NotificationLocaleKey {
  return reason === undefined ? 'restartReasonUnknown' : pluginRestartReasonKeys[reason]
}
