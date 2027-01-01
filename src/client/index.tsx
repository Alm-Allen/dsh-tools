import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { AdvisorMenuSwitch } from './advisor/AdvisorMenuSwitch.tsx'
import { dictionaries as advisorDicts, NS_ADVISOR, type AdvisorLocaleKey } from './advisor/locales.ts'
import { SeedMenuSwitch, type SeedMenuInjected } from './seed/SeedMenuSwitch.tsx'
import { PromptOptimizer } from './prompt-optimizer/PromptOptimizer.tsx'
import { SeedModelFilterSettings } from './seed/SeedModelFilterSettings.tsx'
import { UsageStatsSettings, type UsageModelCatalogGroup } from './usage-stats/UsageStatsSettings.tsx'
import { UsageStatsIcon } from './usage-stats/UsageStatsIcon.tsx'
import { dictionaries as usageStatsDicts, NS_USAGE_STATS, type UsageStatsLocaleKey } from './usage-stats/locales.ts'
import { McpManagementSettings, type McpManagementRemote } from './mcp-management/McpManagementSettings.tsx'
import { createMcpManagementRemote } from './mcp-management/remote.ts'
import { McpManagementIcon } from './mcp-management/McpManagementIcon.tsx'
import { dictionaries as mcpManagementDicts, NS_MCP_MANAGEMENT, type McpLocaleKey } from './mcp-management/locales.ts'
import { refreshSeedDisabledModels } from './seed/model-filter-store.ts'
import { dictionaries as seedDicts, NS_SEED, type SeedLocaleKey } from './seed/locales.ts'
import { NotificationBell } from './notifications/NotificationBell.tsx'
import { createNotificationCenter, type NotificationRecord } from './notifications/center.ts'
import { dictionaries as notificationDicts, NS_NOTIFICATIONS, type NotificationLocaleKey } from './notifications/locales.ts'
import { dictionaries as archivedSessionsDicts, NS_ARCHIVED_SESSIONS, type ArchivedSessionsLocaleKey } from './archived-sessions/locales.ts'
import { getDesktopUpdateBridge, installDesktopUpdateNotifications } from './notifications/desktop-updates.ts'
import { hideOfficialDesktopUpdateButton } from './notifications/hide-desktop-update-button.ts'
import { dismissPendingQuestion, replyToPendingQuestion, type PendingQuestionSource, type QuestionReplyDraft } from './notifications/question-replies.ts'
import { createPluginUpdateMonitor } from './plugin-updates/monitor.ts'
import { createPluginUpdater, installPluginUpdateNotifications, type PluginManagerRemote } from './plugin-updates/notifications.ts'
import { installSessionNotifications, type SessionNotificationSources } from './notifications/session-notifications.ts'
import { dictionaries as memoryDicts, NS_MEMORY, type MemoryLocaleKey } from './memory/locales.ts'
import { MEMORY_TOOL_VIEW_NAMES, MemoryToolRow } from './memory/MemoryToolRow.tsx'
import { PACKAGE_ID } from '../compat.ts'
import {
  TOOLBOX_ENTRY_ID,
  installPluginDetailLayout,
  installPluginReadmeVisibility,
  type ConfigFormLike,
} from './plugin-settings.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-tools-advisor': AdvisorLocaleKey
    'dsh-tools-seed': SeedLocaleKey
    'dsh-tools-notifications': NotificationLocaleKey
    'dsh-tools-archived-sessions': ArchivedSessionsLocaleKey
    'dsh-tools-memory': MemoryLocaleKey
    'dsh-tools-usage-stats': UsageStatsLocaleKey
    'dsh-tools-mcp-management': McpLocaleKey
  }

  interface SlotMap {
    'sidebar.footer.action': { kind: 'list'; scope: 'root'; owner: { readonly wide: boolean } }
  }
}

export const inject = ['slots', 'locale', 'modelDirectories', 'configForms', 'remote', 'remote:pluginManager']

export function apply(ctx: ClientContext): void {
  const configForm = ((): ConfigFormLike<Record<string, unknown>> | undefined => {
    try {
      return ctx.configForms.get<Record<string, unknown>>(TOOLBOX_ENTRY_ID)
    } catch {
      return undefined
    }
  })()
  ctx.effect(() => ctx.locale.register(NS_ADVISOR, advisorDicts), 'dsh-tools: advisor dictionaries')
  ctx.effect(() => ctx.locale.register(NS_SEED, seedDicts), 'dsh-tools: seed dictionaries')
  ctx.effect(() => ctx.locale.register(NS_NOTIFICATIONS, notificationDicts), 'dsh-tools: notification dictionaries')
  ctx.effect(() => ctx.locale.register(NS_ARCHIVED_SESSIONS, archivedSessionsDicts), 'dsh-tools: archived sessions dictionaries')
  ctx.effect(() => ctx.locale.register(NS_MEMORY, memoryDicts), 'dsh-tools: memory dictionaries')
  ctx.effect(() => ctx.locale.register(NS_USAGE_STATS, usageStatsDicts), 'dsh-tools: usage stats dictionaries')
  ctx.effect(() => ctx.locale.register(NS_MCP_MANAGEMENT, mcpManagementDicts), 'dsh-tools: mcp management dictionaries')
  ctx.effect(() => installPluginReadmeVisibility(configForm), 'dsh-tools: plugin page document visibility')
  ctx.effect(() => installPluginDetailLayout(), 'dsh-tools: plugin detail layout')
  ctx.effect(() => hideOfficialDesktopUpdateButton(), 'dsh-tools: hide official desktop update button')
  void refreshSeedDisabledModels()
  const getRemote = () => (ctx.get('remote') as { pluginManager?: PluginManagerRemote } | undefined)?.pluginManager
  const getMcpManagementRemote = (): McpManagementRemote => {
    return createMcpManagementRemote(
      ctx.get('remote') as { readonly $stream?: McpManagementRemote['$stream'] } | undefined,
      name => (ctx as unknown as { get(name: string): unknown }).get(name),
    )
  }
  const pluginUpdates = createPluginUpdateMonitor({ getRemote })
  const notificationCenter = createNotificationCenter({
    storage: typeof window === 'undefined' ? undefined : window.localStorage,
  })
  const notificationText = ctx.locale.bind(NS_NOTIFICATIONS)
  const updatePlugin = createPluginUpdater(getRemote, notificationCenter, notificationText)
  const desktopUpdateBridge = getDesktopUpdateBridge()
  const openDesktopUpdate = (): void => { void desktopUpdateBridge?.open().catch(() => undefined) }
  const answerQuestion = (record: NotificationRecord, reply: string | readonly QuestionReplyDraft[]): Promise<void> => {
    const uiSession = ctx.get('uiSession')
    if (uiSession === undefined) return Promise.reject(new Error('会话界面尚未就绪'))
    return replyToPendingQuestion(uiSession.pendingInteractions as unknown as PendingQuestionSource, record, reply)
  }
  const cancelQuestion = (record: NotificationRecord): Promise<void> => {
    const uiSession = ctx.get('uiSession')
    if (uiSession === undefined) return Promise.reject(new Error('会话界面尚未就绪'))
    return dismissPendingQuestion(uiSession.pendingInteractions as unknown as PendingQuestionSource, record)
  }
  const openSession = (id: string) => {
    const workspace = ctx.get('uiWorkspace')
    if (!workspace) return false
    workspace.openSession(id)
    return true
  }
  ctx.inject(['sessions', 'uiSession'], scope => installSessionNotifications({
    sessions: scope.get('sessions') as SessionNotificationSources['sessions'],
    pending: scope.uiSession.pendingInteractions,
    remote: ctx.get('remote') as SessionNotificationSources['remote'],
    center: notificationCenter, form: configForm, openSession, t: notificationText,
  }))
  ctx.effect(() => {
    const stopPublishing = installPluginUpdateNotifications(pluginUpdates, notificationCenter, notificationText)
    const stopDesktopUpdates = installDesktopUpdateNotifications(notificationCenter, notificationText, desktopUpdateBridge)
    const stopChecking = pluginUpdates.start()
    return () => { stopPublishing(); stopChecking(); stopDesktopUpdates() }
  }, 'dsh-tools: notification center and plugin update checks')

  ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
    name: 'conversation.input.right', id: 'dsh-tools-prompt-optimizer', locale: NS_SEED,
    inject: (sessionId: SessionId) => ({
      getSessionInput: () => {
        const scope: ClientContext | undefined = ctx.get('sessions')?.scope(sessionId)
        return scope?.get('conversation')?.input.for(scope)
      },
    }),
  }, PromptOptimizer))

  ctx.slots.inject('conversation.input.model.options', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-advisor', order: 110,
        locale: NS_ADVISOR,
        inject: (sessionId) => {
          const directory = ctx.modelDirectories.directoryFor(sessionId)
          return {
            sessionId: String(sessionId),
            directory: directory.store,
            load: () => { void directory.load().catch(() => undefined) },
            openSettings: () => { ctx.get('pluginNavigation')?.openBundle(PACKAGE_ID) },
          }
        },
      }, AdvisorMenuSwitch)
    } catch { return () => {} }
  })

  ctx.slots.inject('conversation.input.model.options', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-seed', locale: NS_SEED,
        inject: (sessionId): SeedMenuInjected => {
          const directory = ctx.modelDirectories.directoryFor(sessionId)
          return {
            sessionId: String(sessionId),
            directory: directory.store,
            load: () => { void directory.load().catch(() => undefined) },
          }
        },
      }, SeedMenuSwitch)
    } catch { return () => {} }
  })

  ctx.slots.inject('plugins.bundle.config', () => {
    try {
      return ctx.slots.register({
        name: 'plugins.bundle.config', key: PACKAGE_ID, locale: NS_SEED,
        inject: () => ({
          configForm, archivedT: ctx.locale.bind(NS_ARCHIVED_SESSIONS), memoryT: ctx.locale.bind(NS_MEMORY),
          memoryPickDirectory: () => {
            const workspace = ctx.get('uiWorkspace') as { pickDirectory?: () => Promise<string | null> } | undefined
            try { return workspace?.pickDirectory?.() ?? Promise.resolve(null) } catch { return Promise.resolve(null) }
          },
        }),
      }, SeedModelFilterSettings)
    } catch { return () => {} }
  })

  ctx.slots.inject('settings.section', () => {
    try {
      return ctx.slots.register({
        name: 'settings.section', id: 'dsh-tools-usage-stats', order: 60,
        label: () => ctx.locale.bind(NS_USAGE_STATS)('nav'), locale: NS_USAGE_STATS,
        inject: () => ({
          modelCatalog: ctx.modelDirectories.catalogState,
          pickModelGroups: (groups: readonly UsageModelCatalogGroup[]) => ctx.modelDirectories.pickerGroups(groups),
          loadModelCatalog: () => { void ctx.modelDirectories.readCatalog() },
        }),
      }, UsageStatsSettings)
    } catch { return () => {} }
  })

  ctx.slots.inject('settings.section.icon', () => {
    try {
      return ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-tools-usage-stats' }, UsageStatsIcon)
    } catch { return () => {} }
  })

  ctx.slots.inject('settings.section', () => {
    try {
      return ctx.slots.register({
        name: 'settings.section', id: 'dsh-tools-mcp-management', order: 61,
        label: () => ctx.locale.bind(NS_MCP_MANAGEMENT)('nav'), locale: NS_MCP_MANAGEMENT,
        inject: () => ({ remote: getMcpManagementRemote() }),
      }, McpManagementSettings)
    } catch { return () => {} }
  })

  ctx.slots.inject('settings.section.icon', () => {
    try {
      return ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-tools-mcp-management' }, McpManagementIcon)
    } catch { return () => {} }
  })

  ctx.slots.inject('sidebar.footer.action', () => {
    try {
      return ctx.slots.register({
        // footer 入口按 order 升序排，铃铛留到最后让其他插件图标往左
        name: 'sidebar.footer.action', id: 'dsh-tools-notification-bell', order: 100, locale: NS_NOTIFICATIONS,
        inject: () => ({
          center: notificationCenter,
          openSession, updatePlugin, openDesktopUpdate, answerQuestion, cancelQuestion,
          openBundle: (packageName: string) => { ctx.get('pluginNavigation')?.openBundle(packageName) },
        }),
      }, NotificationBell)
    } catch { return () => {} }
  })

  for (const key of MEMORY_TOOL_VIEW_NAMES) {
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
      name: 'tool.call.toolview', key, locale: NS_MEMORY,
    }, MemoryToolRow))
  }
}
