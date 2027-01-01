import path from 'node:path'
import { z as zod } from 'zod'
import { JsonPreferencesStore } from './json-preferences.ts'
import { dshHomeDir } from '../home.ts'
import type {
  AdvisorActiveConsultation, AdvisorConsultation, AdvisorLimits, AdvisorRoute, AdvisorStateDto,
} from '../../shared/advisor-contracts.ts'

const ROUTE_SCHEMA = zod.object({
  provider: zod.string(),
  model: zod.string(),
  reasoningEffort: zod.string().optional(),
})
const CONSULTATION_HISTORY_LIMIT = 8
const CONSULTATION_TEXT_LIMIT = 6_000
const CONSULTATION_SCHEMA = zod.object({
  id: zod.string(),
  startedAt: zod.number(),
  finishedAt: zod.number(),
  status: zod.string(),
  question: zod.string(),
  focus: zod.string().optional(),
  advice: zod.string(),
  detail: zod.string().optional(),
  advisor: ROUTE_SCHEMA.optional(),
  usage: zod.object({
    inputTokens: zod.number().optional(),
    outputTokens: zod.number().optional(),
    cacheReadTokens: zod.number().optional(),
    cacheWriteTokens: zod.number().optional(),
  }).optional(),
})
const SESSION_SCHEMA = zod.object({
  // The switch is never inherited; absent follows the plugin-level default.
  enabled: zod.boolean().optional(),
  consultations: zod.array(CONSULTATION_SCHEMA).max(CONSULTATION_HISTORY_LIMIT).default([]),
  updatedAt: zod.number().default(0),
})
const DOCUMENT_SCHEMA = zod.object({
  defaults: zod.object({}).default({}),
  sessions: zod.record(zod.string(), SESSION_SCHEMA).default({}),
})
const validateDocument = ((input: unknown) => DOCUMENT_SCHEMA.parse(input) as AdvisorDocument) as (input: unknown) => AdvisorDocument

interface SessionDocument {
  enabled?: boolean
  consultations?: AdvisorConsultation[]
  updatedAt: number
}
interface AdvisorDocument {
  defaults: Record<string, never>
  sessions: Record<string, SessionDocument>
}

export interface AdvisorDefaults extends AdvisorLimits {
  enabled: boolean
  selection: AdvisorRoute | null
}

/**
 * 顾问开关的会话级覆盖与咨询历史；模型和思考强度统一来自插件配置页。
 * Session 开关不继承祖先会话，未显式选择时使用插件的「默认开启顾问」。
 */
export class AdvisorSelectionStore {
  private readonly store: JsonPreferencesStore<AdvisorDocument>
  private pendingConsultations: Promise<unknown> = Promise.resolve()
  /** Live consultations are process-local; completed ones are persisted below. */
  private readonly active = new Map<string, AdvisorActiveConsultation>()
  /** A catalog fallback is a seed, not a user choice: resolve it once per process. */
  private catalogRoute: AdvisorRoute | null | undefined
  readonly filePath: string
  private readonly defaults: () => AdvisorDefaults
  private readonly firstRoute?: () => Promise<AdvisorRoute | null>

  constructor(
    defaults: () => AdvisorDefaults,
    filePath?: string,
    firstRoute?: () => Promise<AdvisorRoute | null>,
  ) {
    this.filePath = filePath ?? path.join(dshHomeDir(), 'storages', 'dsh-chatgpt-subscription-advisor.json')
    this.defaults = defaults
    this.firstRoute = firstRoute
    this.store = new JsonPreferencesStore(validateDocument, this.filePath)
  }

  private async firstAvailableRoute(): Promise<AdvisorRoute | null> {
    if (this.catalogRoute !== undefined) return this.catalogRoute
    const route = await this.firstRoute?.().catch(() => null) ?? null
    // A successful answer is stable for this process; an empty catalog is not cached,
    // because providers may still be registering.
    if (route !== null) this.catalogRoute = route
    return route
  }

  /** 读取一个会话的顾问状态；开关只看本会话覆盖与插件默认，模型路线只取插件配置。 */
  async state(sessionId: string): Promise<AdvisorStateDto> {
    await this.store.hydrate()
    const fallback = this.defaults()
    const saved = this.store.get().sessions
    const effectiveEnabled = saved[sessionId]?.enabled ?? fallback.enabled
    const userRoute = fallback.selection
    const catalogRoute = effectiveEnabled && userRoute === null ? await this.firstAvailableRoute() : null
    const selection = effectiveEnabled ? userRoute ?? catalogRoute : userRoute
    return {
      sessionId,
      enabled: effectiveEnabled,
      selection,
      limits: {
        timeoutMs: fallback.timeoutMs, maxRetries: fallback.maxRetries,
      },
      consultations: saved[sessionId]?.consultations ?? [],
      activeConsultation: this.active.get(sessionId) ?? null,
    }
  }

  /** Mark a consultation as running before its model request starts. */
  beginConsultation(sessionId: string, consultation: AdvisorActiveConsultation): AdvisorActiveConsultation {
    this.active.set(sessionId, consultation)
    return consultation
  }

  /** Persist the completed consultation and clear its live marker if it still owns it. */
  async finishConsultation(sessionId: string, consultation: AdvisorConsultation): Promise<void> {
    const active = this.active.get(sessionId)
    if (active?.id === consultation.id) this.active.delete(sessionId)
    // Across sibling Sessions these are independent, but the shared document is a
    // read-modify-write, so serialize history appends.
    const operation = this.pendingConsultations.then(() => this.recordConsultation(sessionId, consultation))
    this.pendingConsultations = operation.then(() => undefined, () => undefined)
    await operation
  }

  private async recordConsultation(sessionId: string, consultation: AdvisorConsultation): Promise<void> {
    await this.store.hydrate()
    const sessions = { ...this.store.get().sessions }
    const previous: SessionDocument = sessions[sessionId] ?? { updatedAt: 0 }
    const record: AdvisorConsultation = {
      ...consultation,
      question: consultation.question.slice(0, 1_000),
      advice: consultation.advice.slice(0, CONSULTATION_TEXT_LIMIT),
      ...(consultation.detail === undefined ? {} : { detail: consultation.detail.slice(0, 1_000) }),
    }
    sessions[sessionId] = {
      ...previous,
      consultations: [record, ...(previous.consultations ?? [])].slice(0, CONSULTATION_HISTORY_LIMIT),
      updatedAt: Date.now(),
    }
    await this.commit(sessions)
  }

  async update(sessionId: string, patch: { enabled?: boolean | null }): Promise<AdvisorStateDto> {
    await this.store.hydrate()
    const defaultEnabled = this.defaults().enabled
    const sessions = { ...this.store.get().sessions }
    const previous: SessionDocument = sessions[sessionId] ?? { updatedAt: 0 }
    const next: SessionDocument = {
      ...previous,
      updatedAt: Date.now(),
    }
    if (patch.enabled !== undefined) {
      if (patch.enabled === null || patch.enabled === defaultEnabled) delete next.enabled
      else next.enabled = patch.enabled
    }
    sessions[sessionId] = next
    await this.commit(sessions)
    return this.state(sessionId)
  }

  /** Remove saved switches and consultation history for deleted Sessions. */
  async forget(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return
    for (const sessionId of sessionIds) this.active.delete(sessionId)
    const operation = this.pendingConsultations.then(async () => {
      await this.store.hydrate()
      const sessions = { ...this.store.get().sessions }
      let changed = false
      for (const sessionId of sessionIds) {
        if (sessions[sessionId] === undefined) continue
        delete sessions[sessionId]
        changed = true
      }
      if (changed) await this.commit(sessions)
    })
    this.pendingConsultations = operation.then(() => undefined, () => undefined)
    await operation
  }

  private async commit(sessions: Record<string, SessionDocument>): Promise<void> {
    const retained = Object.entries(sessions).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 512)
    await this.store.update({ sessions: Object.fromEntries(retained) })
  }
}
