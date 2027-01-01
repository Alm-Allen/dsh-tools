import { z as zod } from 'zod'
import { JsonPreferencesStore } from './json-preferences.ts'

const CHECKPOINT_SCHEMA = zod.object({
  childId: zod.string(),
  // Only opaque message/call ids are persisted; never transcript text or evidence.
  messageIds: zod.array(zod.string()).default([]),
  toolCallIds: zod.array(zod.string()).default([]),
  // 旧版即使只发送节选也会记录消息 ID，首次恢复时需要重新投影
  fullText: zod.boolean().default(false),
})
const DOCUMENT_SCHEMA = zod.object({
  sessions: zod.record(zod.string(), CHECKPOINT_SCHEMA).default({}),
})

export interface AdvisorInjectionCheckpoint {
  readonly childId: string
  readonly messageIds: readonly string[]
  readonly toolCallIds: readonly string[]
}

interface AdvisorInjectionDocument {
  sessions: Record<string, AdvisorInjectionCheckpoint & { fullText: boolean }>
}

const validateDocument = ((input: unknown) => DOCUMENT_SCHEMA.parse(input) as AdvisorInjectionDocument) as (input: unknown) => AdvisorInjectionDocument

/** Durable per-parent-session bookkeeping for incremental advisor transcript delivery. */
export class AdvisorInjectionStore {
  private readonly store: JsonPreferencesStore<AdvisorInjectionDocument>
  private pending: Promise<void> = Promise.resolve()

  constructor(filePath: string) {
    this.store = new JsonPreferencesStore(validateDocument, filePath)
  }

  async state(sessionId: string): Promise<AdvisorInjectionCheckpoint | undefined> {
    await this.store.hydrate()
    const found = this.store.get().sessions[sessionId]
    return found === undefined ? undefined : { childId: found.childId, messageIds: found.fullText ? [...found.messageIds] : [], toolCallIds: found.fullText ? [...found.toolCallIds] : [] }
  }

  /** Remove saved delivery checkpoints for deleted Sessions. */
  async forget(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return
    const operation = this.pending.then(async () => {
      await this.store.hydrate()
      const sessions = { ...this.store.get().sessions }
      let changed = false
      for (const sessionId of sessionIds) {
        if (sessions[sessionId] === undefined) continue
        delete sessions[sessionId]
        changed = true
      }
      if (changed) await this.store.update({ sessions })
    })
    this.pending = operation.then(() => undefined, () => undefined)
    await operation
  }

  record(sessionId: string, checkpoint: AdvisorInjectionCheckpoint): Promise<void> {
    const operation = this.pending.then(async () => {
      await this.store.hydrate()
      const previous = this.store.get().sessions[sessionId]
      const sameChild = previous?.childId === checkpoint.childId && previous.fullText
      const next = {
        fullText: true,
        childId: checkpoint.childId,
        messageIds: [...new Set([...(sameChild ? previous.messageIds : []), ...checkpoint.messageIds])],
        toolCallIds: [...new Set([...(sameChild ? previous.toolCallIds : []), ...checkpoint.toolCallIds])],
      }
      await this.store.update({ sessions: { ...this.store.get().sessions, [sessionId]: next } })
    })
    this.pending = operation.then(() => undefined, () => undefined)
    return operation
  }
}
