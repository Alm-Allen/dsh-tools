import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  ADVISOR_MENU_PANE_KEY, AdvisorMenuPane, AdvisorMenuSummary, type AdvisorInjected,
} from './advisor/AdvisorMenuOption.tsx'
import { AdvisorPanelSection } from './advisor/AdvisorPanelSection.tsx'
import { dictionaries as advisorDicts, NS_ADVISOR, type AdvisorLocaleKey } from './advisor/locales.ts'
import { SeedMenuSwitch } from './seed/SeedMenuSwitch.tsx'
import { SeedModelFilterSettings } from './seed/SeedModelFilterSettings.tsx'
import { dictionaries as seedDicts, NS_SEED, type SeedLocaleKey } from './seed/locales.ts'
import { PACKAGE_ID } from '../compat.ts'
import {
  TOOLBOX_ENTRY_ID,
  installPluginReadmeVisibility,
  type ConfigFormLike,
} from './plugin-settings.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'dsh-tools-advisor': AdvisorLocaleKey
    'dsh-tools-seed': SeedLocaleKey
  }
}

export const inject = ['slots', 'locale', 'modelDirectories', 'configForms']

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
  ctx.effect(() => installPluginReadmeVisibility(configForm), 'dsh-tools: plugin page document visibility')
  const advisorText = ctx.locale.bind(NS_ADVISOR)

  const advisorInjected = (sessionId: SessionId): AdvisorInjected => {
    const directory = ctx.modelDirectories.directoryFor(sessionId)
    return {
      sessionId: String(sessionId),
      directory: directory.store,
      load: () => { void directory.load().catch(() => undefined) },
    }
  }
  ctx.slots.inject('conversation.input.model.options', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-advisor', order: 110,
        locale: NS_ADVISOR, inject: advisorInjected,
      }, AdvisorMenuSummary)
    } catch { return () => {} }
  })
  ctx.slots.inject('conversation.input.model.pane', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.input.model.pane', key: ADVISOR_MENU_PANE_KEY,
        locale: NS_ADVISOR, inject: advisorInjected,
      }, AdvisorMenuPane)
    } catch { return () => {} }
  })

  ctx.slots.inject('conversation.session.panel.section', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.session.panel.section', id: 'dsh-tools-advisor', order: 170,
        label: () => advisorText('panel.title'), locale: NS_ADVISOR,
      }, AdvisorPanelSection)
    } catch { return () => {} }
  })

  ctx.slots.inject('conversation.input.model.options', () => {
    try {
      return ctx.slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-seed', locale: NS_SEED,
        inject: (sessionId): { sessionId: string } => ({ sessionId: String(sessionId) }),
      }, SeedMenuSwitch)
    } catch { return () => {} }
  })

  ctx.slots.inject('plugins.bundle.config', () => {
    try {
      return ctx.slots.register({
        name: 'plugins.bundle.config', key: PACKAGE_ID, locale: NS_SEED,
        inject: () => ({ configForm }),
      }, SeedModelFilterSettings)
    } catch { return () => {} }
  })
}
