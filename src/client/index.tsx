import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  ADVISOR_MENU_PANE_KEY, AdvisorMenuPane, AdvisorMenuSummary, type AdvisorInjected,
} from './advisor/AdvisorMenuOption.tsx'
import { dictionaries as advisorDicts, NS_ADVISOR, type AdvisorLocaleKey } from './advisor/locales.ts'
import { SeedMenuSwitch } from './seed/SeedMenuSwitch.tsx'
import { dictionaries as seedDicts, NS_SEED, type SeedLocaleKey } from './seed/locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-tools-advisor': AdvisorLocaleKey
    'dsh-tools-seed': SeedLocaleKey
  }
}

interface ClientSlots {
  inject(name: string, factory: () => () => void): void
  register(definition: {
    name: string
    id?: string
    key?: string
    order?: number
    locale: string
    inject?: (sessionId: string) => unknown
  }, component: unknown): () => void
}

export const inject = ['slots', 'locale', 'modelDirectories']

export function apply(ctx: ClientContext): void {
  const slots = (ctx as unknown as { slots: ClientSlots }).slots
  ctx.effect(() => ctx.locale.register(NS_ADVISOR, advisorDicts), 'dsh-tools: advisor dictionaries')
  ctx.effect(() => ctx.locale.register(NS_SEED, seedDicts), 'dsh-tools: seed dictionaries')

  const advisorInjected = (sessionId: string): AdvisorInjected => {
    const directory = ctx.modelDirectories.directoryFor(sessionId as SessionId)
    return {
      sessionId: String(sessionId),
      directory: directory.store,
      load: () => { void directory.load().catch(() => undefined) },
    }
  }
  slots.inject('conversation.input.model.options', () => {
    try {
      return slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-advisor', order: 110,
        locale: NS_ADVISOR, inject: advisorInjected,
      }, AdvisorMenuSummary)
    } catch { return () => {} }
  })
  slots.inject('conversation.input.model.pane', () => {
    try {
      return slots.register({
        name: 'conversation.input.model.pane', key: ADVISOR_MENU_PANE_KEY,
        locale: NS_ADVISOR, inject: advisorInjected,
      }, AdvisorMenuPane)
    } catch { return () => {} }
  })

  slots.inject('conversation.input.model.options', () => {
    try {
      return slots.register({
        name: 'conversation.input.model.options', id: 'dsh-tools-seed', locale: NS_SEED,
        inject: (sessionId): { sessionId: string } => ({ sessionId: String(sessionId) }),
      }, SeedMenuSwitch)
    } catch { return () => {} }
  })
}
