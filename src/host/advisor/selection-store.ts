import path from 'node:path'
import { z as zod } from 'zod'
import { JsonPreferencesStore } from './json-preferences.ts'
import { dshHomeDir } from '../home.ts'
import type {
  AdvisorActiveConsultation, AdvisorConsultation, AdvisorLimits, AdvisorRoute, AdvisorStateDto, AdvisorUsage,
} from '../../shared/advisor-contracts.ts'

const ROUTE_SCHEMA = zod.object({
  provider: zod.string(),
  model: zod.string(),
  reasoningEffort: zod.string().optional(),
})
const USAGE_SCHEMA = zod.object({
  inputTokens: zod.number().default(0),
  outputTokens: zod.number().default(0),
  cacheReadTokens: zod.number().default(0),
  cacheWriteTokens: zod.number().default(0),
  calls: zod.number().default(0),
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
  route: ROUTE_SCHEMA.optional(),
  usage: USAGE_SCHEMA.default({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 }),
  consultations: zod.array(CONSULTATION_SCHEMA).max(CONSULTATION_HISTORY_LIMIT).default([]),
  updatedAt: zod.number().default(0),
})
const DOCUMENT_SCHEMA = zod.object({
  defaults: zod.object({
    route: ROUTE_SCHEMA.optional(),
    // The most recently picked model, shared by conversations without their own selection.
    recentRoute: ROUTE_SCHEMA.optional(),
  }).default({}),
  sessions: zod.record(zod.string(), SESSION_SCHEMA).default({}),
  // Idempotency keys for ledger charges; pruned after their ledger entry is gone.
  charges: zod.record(zod.string(), zod.number()).default({}),
})
const validateDocument = ((input: unknown) => DOCUMENT_SCHEMA.parse(input) as AdvisorDocument) as (input: unknown) => AdvisorDocument

interface SessionDocument {
  enabled?: boolean
  route?: AdvisorRoute
  usage: AdvisorUsage
  consultations?: AdvisorConsultation[]
  updatedAt: number
}
interface AdvisorDocument {
  defaults: { route?: AdvisorRoute; recentRoute?: AdvisorRoute }
  sessions: Record<string, SessionDocument>
  charges: Record<string, number>
}

export interface AdvisorDefaults extends AdvisorLimits {
  enabled: boolean
  selection: AdvisorRoute | null
}

const ZERO_USAGE: AdvisorUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 }

export interface AdvisorSessionHeader {
  readonly parentSession?: unknown
  readonly agentPreset?: string
}

/** Resolve one session's header by id; without a registry every session stands alone. */
export type AdvisorLineage = (sessionId: string) => AdvisorSessionHeader | undefined

/** Bound the ancestor walk; lineage is finite, this only stops a corrupt log. */
const LINEAGE_DEPTH_LIMIT = 16

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function spentTokens(usage: AdvisorUsage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

/**
 * Per-session Advisor choices plus the user-level model preference and cumulative
 * spend. A Session's switch is never inherited; without an explicit Session
 * choice it follows the plugin-level default, and only the model route follows a
 * parent or the user-level default.
 */
export class AdvisorSelectionStore {
  private readonly store: JsonPreferencesStore<AdvisorDocument>
  private pendingUsage: Promise<unknown> = Promise.resolve()
  private pendingConsultations: Promise<unknown> = Promise.resolve()
  /** Live consultations are process-local; completed ones are persisted below. */
  private readonly active = new Map<string, AdvisorActiveConsultation>()
  /** A catalog fallback is a seed, not a user choice: resolve it once per process. */
  private catalogRoute: AdvisorRoute | null | undefined
  readonly filePath: string
  private readonly defaults: () => AdvisorDefaults
  private readonly lineage?: AdvisorLineage
  private readonly firstRoute?: () => Promise<AdvisorRoute | null>

  constructor(
    defaults: () => AdvisorDefaults,
    filePath?: string,
    lineage?: AdvisorLineage,
    firstRoute?: () => Promise<AdvisorRoute | null>,
  ) {
    this.filePath = filePath ?? path.join(dshHomeDir(), 'storages', 'dsh-chatgpt-subscription-advisor.json')
    this.defaults = defaults
    this.lineage = lineage
    this.firstRoute = firstRoute
    this.store = new JsonPreferencesStore(validateDocument, this.filePath)
  }

  private base(fallback: AdvisorDefaults): { route: AdvisorRoute | null; recentRoute: AdvisorRoute | null } {
    const saved = this.store.get().defaults
    return {
      route: saved.route ?? fallback.selection,
      recentRoute: saved.recentRoute ?? null,
    }
  }

  private async firstAvailableRoute(): Promise<AdvisorRoute | null> {
    if (this.catalogRoute !== undefined) return this.catalogRoute
    const route = await this.firstRoute?.().catch(() => null) ?? null
    // A successful answer is stable for this process; an empty catalog is not cached,
    // because providers may still be registering.
    if (route !== null) this.catalogRoute = route
    return route
  }

  /**
   * Effective state for one session. An explicit switch is read only from this
   * Session, so toggling it can never enable a sibling or child; otherwise the
   * plugin-level default applies. The model route may be inherited.
   */
  async state(sessionId: string, header?: AdvisorSessionHeader): Promise<AdvisorStateDto> {
    await this.store.hydrate()
    const fallback = this.defaults()
    const userDefault = this.base(fallback)
    const saved = this.store.get().sessions
    const chain = this.chain(sessionId, header)
    let route: AdvisorRoute | undefined
    for (const id of chain) {
      const entry = saved[id]
      if (entry === undefined) continue
      if (route === undefined) route = entry.route
      if (route !== undefined) break
    }
    const effectiveEnabled = saved[sessionId]?.enabled ?? fallback.enabled
    // An explicit session or ancestor route wins. Only a session that never selected a
    // model follows the latest user choice, then the configured default, then the registry.
    const userRoute = userDefault.recentRoute ?? userDefault.route
    const catalogRoute = effectiveEnabled && userRoute === null ? await this.firstAvailableRoute() : null
    const selection = route ?? (effectiveEnabled ? userRoute ?? catalogRoute : userDefault.route)
    return {
      sessionId,
      enabled: effectiveEnabled,
      selection,
      defaultSelection: userRoute ?? catalogRoute,
      limits: {
        maxTokens: fallback.maxTokens, timeoutMs: fallback.timeoutMs,
        maxRetries: fallback.maxRetries, contextTokenBudget: fallback.contextTokenBudget,
        sessionTokenBudget: fallback.sessionTokenBudget,
      },
      // One budget per conversation: a delegated session reports the spend of the
      // conversation it belongs to, so fan-out cannot multiply the allowance.
      usage: saved[chain[chain.length - 1]!]?.usage ?? { ...ZERO_USAGE },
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
    // read-modify-write: serialize history appends like usage updates above.
    const operation = this.pendingConsultations.then(() => this.recordConsultation(sessionId, consultation))
    this.pendingConsultations = operation.then(() => undefined, () => undefined)
    await operation
  }

  private async recordConsultation(sessionId: string, consultation: AdvisorConsultation): Promise<void> {
    await this.store.hydrate()
    const sessions = { ...this.store.get().sessions }
    const previous: SessionDocument = sessions[sessionId] ?? { usage: { ...ZERO_USAGE }, updatedAt: 0 }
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

  async update(sessionId: string, patch: { enabled?: boolean | null; selection?: AdvisorRoute | null }): Promise<AdvisorStateDto> {
    await this.store.hydrate()
    const defaultEnabled = this.defaults().enabled
    const sessions = { ...this.store.get().sessions }
    const previous: SessionDocument = sessions[sessionId] ?? {
      usage: { ...ZERO_USAGE }, updatedAt: 0,
    }
    const next: SessionDocument = {
      ...previous,
      usage: previous.usage,
      updatedAt: Date.now(),
    }
    if (patch.enabled !== undefined) {
      if (patch.enabled === null || patch.enabled === defaultEnabled) delete next.enabled
      else next.enabled = patch.enabled
    }
    if (patch.selection !== undefined) {
      if (patch.selection === null) delete next.route
      else next.route = patch.selection
    }
    sessions[sessionId] = next
    // Remember the latest user-level choice so a new conversation starts on that model.
    const recent = patch.selection === undefined || patch.selection === null
      ? undefined
      : { ...this.store.get().defaults, recentRoute: patch.selection }
    await this.commit(sessions, recent)
    return this.state(sessionId)
  }

  async setDefault(route: AdvisorRoute | null): Promise<void> {
    await this.store.hydrate()
    const defaults: AdvisorDocument['defaults'] = { ...this.store.get().defaults }
    if (route === null) {
      delete defaults.route
      delete defaults.recentRoute
    } else {
      defaults.route = route
      defaults.recentRoute = route
    }
    await this.store.update({ defaults })
  }

  /**
   * Add one consultation's spend and return the conversation's total. Spend lands on
   * the lineage root whichever member consulted.
   */
  budgetSessionId(sessionId: string, header?: AdvisorSessionHeader): string {
    const chain = this.chain(sessionId, header)
    return chain[chain.length - 1]!
  }

  async addUsage(sessionId: string, usage: AdvisorUsage, header?: AdvisorSessionHeader, chargeId?: string): Promise<AdvisorUsage> {
    // Siblings can consult concurrently and the shared total is a read-modify-write;
    // queue it so one consultation cannot overwrite another.
    const operation = this.pendingUsage.then(() => this.recordUsage(sessionId, usage, header, chargeId))
    this.pendingUsage = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async recordUsage(sessionId: string, usage: AdvisorUsage, header?: AdvisorSessionHeader, chargeId?: string): Promise<AdvisorUsage> {
    const state = await this.state(sessionId, header)
    const charges = { ...this.store.get().charges }
    // A ledger replay after a crash must not charge the same consultation twice.
    if (chargeId !== undefined && charges[chargeId] !== undefined) return state.usage
    const chain = this.chain(sessionId, header)
    const budgetSessionId = chain[chain.length - 1]!
    const sessions = { ...this.store.get().sessions }
    // Spend saved on a delegated session before the lineage walk still belongs to the
    // conversation: fold it in once and zero that record.
    const own = budgetSessionId === sessionId ? undefined : sessions[sessionId]?.usage
    const folded = own !== undefined && spentTokens(own) > 0 ? own : undefined
    const merged: AdvisorUsage = {
      inputTokens: state.usage.inputTokens + (folded?.inputTokens ?? 0) + usage.inputTokens,
      outputTokens: state.usage.outputTokens + (folded?.outputTokens ?? 0) + usage.outputTokens,
      cacheReadTokens: state.usage.cacheReadTokens + (folded?.cacheReadTokens ?? 0) + usage.cacheReadTokens,
      cacheWriteTokens: state.usage.cacheWriteTokens + (folded?.cacheWriteTokens ?? 0) + usage.cacheWriteTokens,
      calls: state.usage.calls + (folded?.calls ?? 0) + usage.calls,
    }
    if (folded !== undefined) {
      sessions[sessionId] = { ...sessions[sessionId]!, usage: { ...ZERO_USAGE }, updatedAt: Date.now() }
    }
    const previous: SessionDocument = sessions[budgetSessionId] ?? { usage: { ...ZERO_USAGE }, updatedAt: 0 }
    sessions[budgetSessionId] = { ...previous, usage: merged, updatedAt: Date.now() }
    if (chargeId !== undefined) charges[chargeId] = Date.now()
    await this.commit(sessions, undefined, charges)
    return merged
  }

  /** Drop old idempotency keys while retaining every ledger entry and recent charge. */
  async pruneCharges(active: ReadonlySet<string>): Promise<void> {
    const operation = this.pendingUsage.then(async () => {
      await this.store.hydrate()
      const current = this.store.get().charges
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1_000
      const next = Object.fromEntries(Object.entries(current).filter(([id, recordedAt]) => active.has(id) || recordedAt >= cutoff))
      const changed = Object.keys(next).length !== Object.keys(current).length
        || Object.keys(next).some((id) => current[id] === undefined)
      if (changed) await this.store.update({ charges: next })
    })
    this.pendingUsage = operation.then(() => undefined, () => undefined)
    await operation
  }

  /**
   * This session's id followed by each resolvable ancestor. The caller's header seeds
   * the walk, so a delegated session reaches its parent after the registry forgets it.
   */
  private chain(sessionId: string, header?: AdvisorSessionHeader): string[] {
    const chain = [sessionId]
    const seen = new Set(chain)
    let resolved = header ?? this.headerOf(sessionId)
    for (let depth = 0; depth < LINEAGE_DEPTH_LIMIT; depth += 1) {
      const parent = stringOf(resolved?.parentSession)
      if (parent === undefined || seen.has(parent)) return chain
      seen.add(parent)
      chain.push(parent)
      resolved = this.headerOf(parent)
    }
    return chain
  }

  private headerOf(sessionId: string): AdvisorSessionHeader | undefined {
    try {
      return this.lineage?.(sessionId)
    } catch {
      // A registry that cannot answer is a missing ancestor, never a failure.
      return undefined
    }
  }

  private async commit(
    sessions: Record<string, SessionDocument>,
    defaults?: AdvisorDocument['defaults'],
    charges?: AdvisorDocument['charges'],
  ): Promise<void> {
    const retained = Object.entries(sessions).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, 512)
    const patch: Partial<AdvisorDocument> = { sessions: Object.fromEntries(retained) }
    if (defaults !== undefined) patch.defaults = defaults
    if (charges !== undefined) patch.charges = charges
    await this.store.update(patch)
  }
}
