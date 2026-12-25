import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomeDir } from '../home.ts'
import { normalizeProjectRoot, memoryDatabasePath, memoryProjectMetadataDir, memoryProjectMetadataPath, memoryStorageDir, MemoryProjectRootError, type NormalizedProjectRoot } from './project-root.ts'
import { MemoryVectorExtensionError, SqliteMemoryStore, type MemoryListOptions, type MemoryUpdateInput, type MemoryVectorSearchOptions, type MemoryWriteInput, type MemoryHit, type MemoryRecord, type WorkHistoryRecord, type WorkHistoryWriteInput } from './store.ts'

interface MemoryAgentLike {
  id?: unknown
  session?: { id?: unknown; header?: { cwd?: unknown; origin?: unknown }; deriveMessages?: () => unknown }
}

interface WorkingDirectoryLike { get?(session: unknown): unknown }

export interface MemoryProjectContext extends NormalizedProjectRoot {
  readonly store: SqliteMemoryStore
}

export interface MemoryProjectSummary {
  readonly projectKey: string
  readonly rootPath: string | null
  readonly count: number
  readonly updatedAt: number | null
}

export interface MemoryServiceOptions {
  readonly home?: () => string
  readonly now?: () => number
}

function latestTurnNumber(agentInput: unknown): number | undefined {
  const session = (agentInput as { session?: { snapshotEvents?: () => readonly unknown[] } } | undefined)?.session
  const events = session?.snapshotEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index] as { type?: unknown; data?: { turn?: unknown } } | undefined
    if (event?.type === 'turn/start' && typeof event.data?.turn === 'number') return event.data.turn
  }
  return undefined
}

/** Resolves a Session's authoritative working directory into one project-scoped SQLite store. */
export class MemoryService {
  private readonly stores = new Map<string, SqliteMemoryStore>()
  private readonly home: () => string
  private readonly now?: () => number
  constructor(private readonly ctx: Context, options: MemoryServiceOptions = {}) {
    this.home = options.home ?? dshHomeDir
    this.now = options.now
  }

  private rootCandidateFor(agent: MemoryAgentLike): string | undefined {
    const session = agent.session
    if (session === undefined) return undefined
    try {
      const workingDirectory = this.ctx.get('workingDirectory') as WorkingDirectoryLike | undefined
      const value = workingDirectory?.get?.(session)
      if (typeof value === 'string' && value.trim() !== '') return value
    } catch { /* fall through to the Session header below */ }
    const cwd = session.header?.cwd
    return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined
  }

  async contextFor(agentInput: unknown): Promise<MemoryProjectContext> {
    const agent = agentInput as MemoryAgentLike | undefined
    const candidate = agent === undefined ? undefined : this.rootCandidateFor(agent)
    if (candidate === undefined) throw new MemoryProjectRootError('当前 Session 没有可靠的项目根，已进入无项目记忆模式。')
    const normalized = await normalizeProjectRoot(candidate)
    this.rememberProjectRoot(normalized)
    return { ...normalized, store: this.getStore(normalized.projectKey) }
  }

  getStore(projectKey: string): SqliteMemoryStore {
    const filePath = memoryDatabasePath(projectKey, this.home())
    let store = this.stores.get(filePath)
    if (store === undefined) {
      store = new SqliteMemoryStore({ filePath, projectKey, ...(this.now === undefined ? {} : { now: this.now }) })
      this.stores.set(filePath, store)
    }
    return store
  }

  private rememberProjectRoot(root: NormalizedProjectRoot): void {
    try {
      mkdirSync(memoryProjectMetadataDir(this.home()), { recursive: true, mode: 0o700 })
      writeFileSync(memoryProjectMetadataPath(root.projectKey, this.home()), JSON.stringify({ rootPath: root.canonicalPath }), { mode: 0o600 })
    } catch { /* 元数据只用于管理页显示，不影响项目记忆读写 */ }
  }

  listProjects(): MemoryProjectSummary[] {
    let fileNames: string[]
    try { fileNames = readdirSync(memoryStorageDir(this.home())) } catch { return [] }
    const summaryList: MemoryProjectSummary[] = []
    for (const name of fileNames) {
      if (!name.endsWith('.sqlite')) continue
      const projectKey = name.slice(0, -7)
      if (!/^[0-9a-f]{64}$/.test(projectKey)) continue
      try {
        const store = this.getStore(projectKey)
        const count = store.count()
        if (count === 0) {
          store.close()
          this.stores.delete(memoryDatabasePath(projectKey, this.home()))
          continue
        }
        const records = store.list({ limit: 500 })
        let rootPath: string | null = null
        try {
          const parsed = JSON.parse(readFileSync(memoryProjectMetadataPath(projectKey, this.home()), 'utf8')) as { rootPath?: unknown }
          if (typeof parsed.rootPath === 'string') rootPath = parsed.rootPath
        } catch { /* 旧库可能还没有根路径元数据 */ }
        summaryList.push({ projectKey, rootPath, count, updatedAt: records[0]?.updatedAt ?? null })
      } catch (error) {
        if (error instanceof MemoryVectorExtensionError) throw error
        // 单个损坏的库不阻塞其它项目
      }
    }
    return summaryList.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.projectKey.localeCompare(right.projectKey))
  }

  private async storeFor(agentInput: unknown): Promise<SqliteMemoryStore> { return (await this.contextFor(agentInput)).store }

  async write(agentInput: unknown, input: MemoryWriteInput): Promise<MemoryRecord> {
    const agent = agentInput as MemoryAgentLike | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    return (await this.storeFor(agentInput)).write({ ...input, ...(input.sourceSessionId === undefined && sessionId !== '' ? { sourceSessionId: sessionId } : {}) })
  }

  async writeWorkHistory(agentInput: unknown, input: WorkHistoryWriteInput): Promise<WorkHistoryRecord> {
    const agent = agentInput as MemoryAgentLike | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    const turn = input.turn ?? latestTurnNumber(agentInput)
    return (await this.storeFor(agentInput)).writeWorkHistory({
      ...input,
      ...(input.sourceSessionId === undefined && sessionId !== '' ? { sourceSessionId: sessionId } : {}),
      ...(turn === undefined ? {} : { turn }),
    })
  }

  async listWorkHistories(agentInput: unknown, limit = 100): Promise<WorkHistoryRecord[]> { return (await this.storeFor(agentInput)).listWorkHistories(limit) }

  async get(agentInput: unknown, id: string): Promise<MemoryRecord | undefined> { return (await this.storeFor(agentInput)).get(id) }
  async list(agentInput: unknown, options: MemoryListOptions = {}): Promise<MemoryRecord[]> { return (await this.storeFor(agentInput)).list(options) }
  async update(agentInput: unknown, id: string, patch: MemoryUpdateInput): Promise<MemoryRecord> { return (await this.storeFor(agentInput)).update(id, patch) }
  async delete(agentInput: unknown, id: string): Promise<boolean> { return (await this.storeFor(agentInput)).delete(id) }
  async searchFullText(agentInput: unknown, query: string, options: Omit<Parameters<SqliteMemoryStore['searchFullText']>[1], 'query'> = {}): Promise<MemoryHit[]> { return (await this.storeFor(agentInput)).searchFullText(query, options) }
  async searchVector(agentInput: unknown, query: string, options: MemoryVectorSearchOptions = {}): Promise<MemoryHit[]> { return (await this.storeFor(agentInput)).searchVector(query, options) }
  async clear(agentInput: unknown): Promise<number> { return (await this.storeFor(agentInput)).clear() }
  async exportData(agentInput: unknown) { return (await this.storeFor(agentInput)).exportData() }
  async reindex(agentInput: unknown): Promise<number> { return (await this.storeFor(agentInput)).reindexEmbeddings() }

  close(): void {
    for (const store of this.stores.values()) store.close()
    this.stores.clear()
  }
}
