import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { AdvisorEffortTrigger, AdvisorModelTrigger, type AdvisorInjected } from './advisor/AdvisorModelOption.tsx'
import { dictionaries as advisorDicts, NS_ADVISOR, type AdvisorLocaleKey } from './advisor/locales.ts'
import { installAdvisorStyles } from './advisor/styles.ts'
import { SeedMenuSwitch } from './seed/SeedMenuSwitch.tsx'
import { dictionaries as seedDicts, NS_SEED, type SeedLocaleKey } from './seed/locales.ts'
import { installSeedStyles } from './seed/styles.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-tools-advisor': AdvisorLocaleKey
    'dsh-tools-seed': SeedLocaleKey
  }
}

interface ClientSlots {
  inject(name: string, factory: () => () => void): void
  register(definition: { name: string; id: string; order?: number; locale: string; inject: (sessionId: string) => unknown }, component: unknown): () => void
}

export const inject = ['slots', 'locale', 'modelDirectories']

export function apply(ctx: ClientContext): void {
  const slots = (ctx as unknown as { slots: ClientSlots }).slots
  ctx.effect(() => ctx.locale.register(NS_ADVISOR, advisorDicts), 'dsh-tools: advisor dictionaries')
  ctx.effect(() => installAdvisorStyles(), 'dsh-tools: advisor styles')
  ctx.effect(() => ctx.locale.register(NS_SEED, seedDicts), 'dsh-tools: seed dictionaries')
  ctx.effect(() => installSeedStyles(), 'dsh-tools: seed styles')

  slots.inject('conversation.input.right', () => {
    try {
      const inject = (sessionId: string): AdvisorInjected => {
        const directory = ctx.modelDirectories.directoryFor(sessionId as SessionId)
        return { sessionId: String(sessionId), directory: directory.store, load: () => { void directory.load().catch(() => undefined) } }
      }
      const modelRow = slots.register({
        name: 'conversation.input.right', id: 'dsh-tools-advisor-model', order: 52, locale: NS_ADVISOR, inject,
      }, AdvisorModelTrigger)
      const effortRow = slots.register({
        name: 'conversation.input.right', id: 'dsh-tools-advisor-effort', order: 53, locale: NS_ADVISOR, inject,
      }, AdvisorEffortTrigger)
      return () => { effortRow(); modelRow() }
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
