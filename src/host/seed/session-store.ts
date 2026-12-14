/**
 * Per-session override for the condensed reasoning seed.
 *
 * The plugin Config keeps the default for sessions that never chose a value;
 * this file stores only sessions whose switch differs from that default. It is
 * deliberately not written into the session log: the seed itself is a request-
 * local projection, and the preference is plugin state, not conversation data.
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

interface SeedSessionDocument {
  readonly version: 1
  readonly overrides: Record<string, boolean>
}

const MAX_OVERRIDES = 10_000
let writeSequence = 0

function emptyDocument(): SeedSessionDocument {
  return { version: 1, overrides: {} }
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
  return { version: 1, overrides }
}

/**
 * Durable overrides for the composer's per-session seed switch.
 *
 * Reads are synchronous after {@link hydrate}; every request can ask without
 * waiting on disk. Writes are serialized and atomic so two conversations
 * toggling at once cannot lose one another.
 */
export class ReasoningSeedSessionStore {
  private readonly overrides = new Map<string, boolean>()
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

  /** Store one Session's choice; a value equal to the default removes the override. */
  async setEnabled(sessionId: string, enabled: boolean, defaultEnabled: boolean): Promise<{ readonly enabled: boolean, readonly defaultEnabled: boolean }> {
    const id = sessionId.trim()
    if (!isReasoningSeedSessionId(id)) throw new Error('A valid Session id is required.')
    await this.hydrate()
    const operation = this.writing.then(async () => {
      if (enabled === defaultEnabled) this.overrides.delete(id)
      else this.overrides.set(id, enabled)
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
  }

  private async write(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    writeSequence += 1
    const temporary = `${this.filePath}.tmp.${process.pid}.${writeSequence}`
    const document: SeedSessionDocument = {
      version: 1,
      overrides: Object.fromEntries([...this.overrides.entries()].sort(([left], [right]) => left.localeCompare(right))),
    }
    try {
      await fs.writeFile(temporary, JSON.stringify(document, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
      await fs.rename(temporary, this.filePath)
    } finally {
      await fs.unlink(temporary).catch(() => undefined)
    }
  }
}
