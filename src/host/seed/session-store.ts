/**
 * Per-session override for the condensed reasoning seed.
 *
 * The plugin Config keeps the default for sessions that never chose a value;
 * this file stores every explicit Session choice, plus the model ids the
 * filter page has switched off. An explicit choice stays stored even when it
 * matches the current plugin default, so changing that default later cannot
 * flip a Session the user already switched off. It is deliberately not
 * written into the session log: the seed itself is a request-local projection,
 * and these preferences are plugin state, not conversation data.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { dshHomeDir } from '../home.ts'

/** The document location; one small JSON file for every Session override. */
export function reasoningSeedSessionPath(): string {
  return path.join(dshHomeDir(), 'storages', 'dsh-tools-reasoning-seed.json')
}

/** A Session id accepted by the route and store. */
export function isReasoningSeedSessionId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const id = value.trim()
  return id !== '' && id.length <= 256 && !/\u0000/.test(id)
}

function normalizedModelId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim()
  if (id === '' || id.length > 512 || id.includes('\u0000')) return undefined
  return id
}

/** A model id accepted by the filter route and store. */
export function isReasoningSeedModelId(value: unknown): value is string {
  return normalizedModelId(value) !== undefined
}

interface SeedSessionDocument {
  readonly version: 1
  readonly overrides: Record<string, boolean>
  readonly disabledModelIds: readonly string[]
}

const MAX_OVERRIDES = 10_000
const MAX_DISABLED_MODELS = 10_000
let writeSequence = 0

function emptyDocument(): SeedSessionDocument {
  return { version: 1, overrides: {}, disabledModelIds: [] }
}

function parseDocument(value: unknown): SeedSessionDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return emptyDocument()
  const record = value as Record<string, unknown>
  const raw = typeof record.overrides === 'object' && record.overrides !== null && !Array.isArray(record.overrides)
    ? record.overrides as Record<string, unknown>
    : {}
  const overrides: Record<string, boolean> = {}
  for (const [key, enabled] of Object.entries(raw)) {
    if (typeof enabled !== 'boolean' || !isReasoningSeedSessionId(key)) continue
    overrides[key.trim()] = enabled
  }
  const disabled = new Set<string>()
  if (Array.isArray(record.disabledModelIds)) {
    for (const value of record.disabledModelIds) {
      const id = normalizedModelId(value)
      if (id === undefined) continue
      disabled.add(id)
      if (disabled.size >= MAX_DISABLED_MODELS) break
    }
  }
  return { version: 1, overrides, disabledModelIds: [...disabled].sort((left, right) => left.localeCompare(right)) }
}

/**
 * Durable preferences for the per-session seed switch and the global model filter.
 *
 * Reads are synchronous after {@link hydrate}; every request can ask without
 * waiting on disk. Writes are serialized and atomic so two conversations
 * toggling at once cannot lose one another.
 */
export class ReasoningSeedSessionStore {
  private readonly overrides = new Map<string, boolean>()
  private readonly disabledModelIds = new Set<string>()
  private loaded: Promise<void> | undefined
  private writing: Promise<unknown> = Promise.resolve()

  constructor(private readonly filePath = reasoningSeedSessionPath()) {}

  /** The file this instance reads and writes; exposed for tests and diagnostics. */
  path(): string { return this.filePath }

  /** Load once; a missing or malformed document is treated as no overrides. */
  hydrate(): Promise<void> {
    this.loaded ??= this.read()
    return this.loaded
  }

  /** The current value for one Session, synchronously, after hydration. */
  enabled(sessionId: string | undefined, defaultEnabled: boolean): boolean {
    if (!isReasoningSeedSessionId(sessionId)) return defaultEnabled
    return this.overrides.get(sessionId.trim()) ?? defaultEnabled
  }

  /** The current value, waiting for the one-time hydration when needed. */
  async enabledAsync(sessionId: string | undefined, defaultEnabled: boolean): Promise<boolean> {
    await this.hydrate()
    return this.enabled(sessionId, defaultEnabled)
  }

  /** Read the switch state and the default it falls back to. */
  async status(sessionId: string, defaultEnabled: boolean): Promise<{ readonly enabled: boolean, readonly defaultEnabled: boolean }> {
    return { enabled: await this.enabledAsync(sessionId, defaultEnabled), defaultEnabled }
  }

  /** Store one Session's explicit choice; it stays authoritative over later default changes. */
  async setEnabled(sessionId: string, enabled: boolean, defaultEnabled: boolean): Promise<{ readonly enabled: boolean, readonly defaultEnabled: boolean }> {
    const id = sessionId.trim()
    if (!isReasoningSeedSessionId(id)) throw new Error('A valid Session id is required.')
    await this.hydrate()
    const operation = this.writing.then(async () => {
      this.overrides.set(id, enabled)
      // This is a preference, not an audit log. Keep the file bounded if a
      // profile opens thousands of short-lived sessions.
      while (this.overrides.size > MAX_OVERRIDES) {
        const oldest = this.overrides.keys().next().value
        if (oldest === undefined) break
        this.overrides.delete(oldest)
      }
      await this.write()
    })
    this.writing = operation.then(() => undefined, () => undefined)
    await operation
    return { enabled: this.enabled(id, defaultEnabled), defaultEnabled }
  }

  /** Remove choices for sessions the Host has confirmed deleted. */
  async forget(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return
    await this.hydrate()
    const idSet = new Set(sessionIds.filter(isReasoningSeedSessionId).map(id => id.trim()))
    const operation = this.writing.then(async () => {
      let changed = false
      for (const id of idSet) if (this.overrides.delete(id)) changed = true
      if (changed) await this.write()
    })
    this.writing = operation.then(() => undefined, () => undefined)
    await operation
  }

  // 只保存用户手动停用的模型，内置排除规则不写入偏好
  async disabledModels(): Promise<string[]> {
    await this.hydrate()
    return [...this.disabledModelIds].sort((left, right) => left.localeCompare(right))
  }

  /** Whether the seed may run for one model id. An empty id cannot be filtered. */
  async modelEnabledAsync(modelId: unknown): Promise<boolean> {
    const id = normalizedModelId(modelId)
    if (id === undefined) return true
    await this.hydrate()
    return !this.disabledModelIds.has(id)
  }

  /** Replace the disabled model-id set; the filter page saves the complete selection. */
  async setDisabledModels(values: readonly unknown[]): Promise<string[]> {
    const next = new Set<string>()
    for (const value of values) {
      const id = normalizedModelId(value)
      if (id === undefined) throw new Error('Every disabled model id must be a non-empty string.')
      next.add(id)
      if (next.size > MAX_DISABLED_MODELS) throw new Error('Too many disabled model ids.')
    }
    await this.hydrate()
    const operation = this.writing.then(async () => {
      this.disabledModelIds.clear()
      for (const id of next) this.disabledModelIds.add(id)
      await this.write()
    })
    this.writing = operation.then(() => undefined, () => undefined)
    await operation
    return [...next].sort((left, right) => left.localeCompare(right))
  }

  private async read(): Promise<void> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await fs.readFile(this.filePath, 'utf8')) as unknown
    } catch {
      return
    }
    const document = parseDocument(parsed)
    this.overrides.clear()
    for (const [id, enabled] of Object.entries(document.overrides)) this.overrides.set(id, enabled)
    this.disabledModelIds.clear()
    for (const id of document.disabledModelIds) this.disabledModelIds.add(id)
  }

  private async write(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    writeSequence += 1
    const temporary = `${this.filePath}.tmp.${process.pid}.${writeSequence}`
    const document: SeedSessionDocument = {
      version: 1,
      overrides: Object.fromEntries([...this.overrides.entries()].sort(([left], [right]) => left.localeCompare(right))),
      disabledModelIds: [...this.disabledModelIds].sort((left, right) => left.localeCompare(right)),
    }
    try {
      await fs.writeFile(temporary, JSON.stringify(document, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      await fs.rename(temporary, this.filePath)
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
  }
}
