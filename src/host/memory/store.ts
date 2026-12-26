import { mkdirSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import * as sqliteVec from 'sqlite-vec'
import { MEMORY_STATUSES, WORK_HISTORY_TAG, type MemoryStatus } from '../../shared/memory-contracts.ts'
import type { MemoryTransferPreviewRecordSampleDto, MemoryTransferRecordDto, MemoryTransferRecordSnapshotDto } from '../../shared/memory-transfer.ts'

export const MEMORY_SCHEMA_VERSION = 5
export const MEMORY_EMBEDDING_MODEL = 'dsh-tools-hash-embedding-v1'
export const MEMORY_EMBEDDING_DIMENSION = 256
export const MEMORY_EMBEDDING_VERSION = 1
export const MEMORY_KINDS = ['fact', 'decision', 'preference', 'reference', 'note'] as const
export type MemoryKind = typeof MEMORY_KINDS[number]

export class MemoryStoreError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryStoreError' }
}

export class MemoryVectorExtensionError extends MemoryStoreError {
  constructor(message: string) { super(message); this.name = 'MemoryVectorExtensionError' }
}

export interface MemoryRecord {
  readonly id: string
  readonly projectKey: string
  readonly kind: MemoryKind
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tags: readonly string[]
  readonly sourceSessionId?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly status: MemoryStatus
  readonly reason: string
  readonly revision: number
  readonly deletedAt?: number
}

export interface MemoryWriteInput {
  readonly status?: 'active' | 'needs_review'
  readonly reason?: string
  readonly id?: string
  readonly kind: MemoryKind
  readonly title: string
  readonly summary?: string
  readonly content: string
  readonly tags?: readonly string[]
  readonly sourceSessionId?: string
}

export interface MemoryUpdateInput {
  readonly revision?: number
  readonly status?: MemoryStatus
  readonly reason?: string
  readonly kind?: MemoryKind
  readonly title?: string
  readonly summary?: string
  readonly content?: string
  readonly tags?: readonly string[]
}

export interface MemoryListOptions {
  readonly kind?: MemoryKind
  readonly tag?: string
  readonly limit?: number
  readonly status?: MemoryStatus
  readonly knowledgeOnly?: boolean
}
export interface MemoryHit { readonly record: MemoryRecord; readonly score: number }
export interface MemorySearchOptions extends MemoryListOptions { readonly query: string }
export type MemoryVectorSearchOptions = MemoryListOptions
export interface MemoryTagCount { readonly tag: string; readonly count: number }
export interface MemoryOverview { readonly reviewCount?: number; readonly total: number; readonly tagCounts: readonly MemoryTagCount[]; readonly untaggedCount: number }

export interface MemoryExport {
  readonly schemaVersion: number
  readonly projectKey: string
  readonly exportedAt: number
  readonly records: readonly MemoryRecord[]
}

export type MemoryEmbeddingProvider = (text: string, dimension: number) => Float32Array

/** Deterministic local embedding for the first phase; no native extension is required. */
export function hashEmbedding(text: string, dimension: number = MEMORY_EMBEDDING_DIMENSION): Float32Array {
  if (!Number.isInteger(dimension) || dimension < 8) throw new MemoryStoreError('向量维度必须是至少为 8 的整数。')
  const vector = new Float32Array(dimension)
  const normalized = text.normalize('NFKC').toLocaleLowerCase()
  const words = normalized.match(/[\p{L}\p{N}_]+/gu) ?? []
  const featureList: string[] = []
  for (const word of words) {
    featureList.push(`w:${word}`)
    if (word.length >= 3) {
      for (let index = 0; index + 2 < word.length; index++) featureList.push(`g:${word.slice(index, index + 3)}`)
    }
    if (word.length >= 2 && word.length <= 8) {
      for (const char of word) featureList.push(`c:${char}`)
    }
  }
  for (const feature of featureList) {
    let hash = 2166136261
    for (let index = 0; index < feature.length; index++) {
      hash ^= feature.charCodeAt(index)
      hash = Math.imul(hash, 16777619)
    }
    const slot = (hash >>> 0) % dimension
    vector[slot] += ((hash >>> 16) & 1) === 1 ? 1 : -1
  }
  let length = 0
  for (const value of vector) length += value * value
  length = Math.sqrt(length)
  if (length === 0) return vector
  for (let index = 0; index < vector.length; index++) vector[index] = vector[index]! / length
  return vector
}

interface MemoryRow extends Record<string, unknown> {
  id: string; project_key: string; kind: string; title: string; summary: string; content: string; tags: string
  source_session_id: string | null; created_at: number; updated_at: number; deleted_at: number | null
  status: MemoryStatus; reason: string; revision: number
}

function recordOf(row: MemoryRow): MemoryRecord {
  let tags: string[] = []
  try { const parsed = JSON.parse(row.tags) as unknown; if (Array.isArray(parsed)) tags = parsed.filter((item): item is string => typeof item === 'string') } catch { tags = [] }
  return {
    id: row.id, projectKey: row.project_key, kind: row.kind as MemoryKind, title: row.title, summary: row.summary,
    status: row.status, revision: row.revision, reason: row.reason,
    content: row.content, tags, ...(row.source_session_id === null ? {} : { sourceSessionId: row.source_session_id }),
    createdAt: row.created_at, updatedAt: row.updated_at, ...(row.deleted_at === null ? {} : { deletedAt: row.deleted_at }),
  }
}

function transferSnapshotOf(record: MemoryRecord): MemoryTransferRecordSnapshotDto {
  return {
    id: record.id, kind: record.kind, title: record.title, summary: record.summary, content: record.content,
    tags: [...record.tags], ...(record.sourceSessionId === undefined ? {} : { sourceSessionId: record.sourceSessionId }),
    createdAt: record.createdAt, updatedAt: record.updatedAt, status: record.status, reason: record.reason,
    revision: record.revision, ...(record.deletedAt === undefined ? {} : { deletedAt: record.deletedAt }),
  }
}

function transferSnapshotKey(snapshot: MemoryTransferRecordSnapshotDto): string {
  return JSON.stringify([
    snapshot.id, snapshot.kind, snapshot.title, snapshot.summary, snapshot.content, snapshot.tags,
    snapshot.sourceSessionId ?? null, snapshot.createdAt, snapshot.updatedAt, snapshot.status,
    snapshot.reason, snapshot.revision, snapshot.deletedAt ?? null,
  ])
}

function transferRecordKey(record: MemoryTransferRecordDto): string {
  return JSON.stringify([transferSnapshotKey(record), record.revisions.map(transferSnapshotKey)])
}

export interface MemoryTransferRecordComparison {
  readonly newCount: number
  readonly duplicateCount: number
  readonly conflictCount: number
  readonly conflictSamples: readonly MemoryTransferPreviewRecordSampleDto[]
  readonly duplicateSamples: readonly MemoryTransferPreviewRecordSampleDto[]
}

export interface MemoryTransferRecordImportResult {
  readonly added: number
  readonly skippedDuplicates: number
  readonly conflicts: number
  readonly conflictRecordIds: readonly string[]
}

function filterKnowledge(where: string[], params: (string | number | Uint8Array)[], options: MemoryListOptions): void {
  if (options.knowledgeOnly) {
    where.push('NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)')
    params.push(WORK_HISTORY_TAG)
    if (!options.status) where.push("m.status <> 'superseded'")
  }
  if (options.status) {
    where.push('m.status = ?')
    params.push(options.status)
  }
}

function vectorBuffer(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength))
}

/** One project's SQLite database; the file name is derived from the normalized project key. */
export class SqliteMemoryStore {
  readonly filePath: string
  readonly projectKey: string
  private readonly db: DatabaseSync
  private readonly now: () => number
  private readonly dimension: number
  private readonly embed: MemoryEmbeddingProvider
  private readonly embeddingModel: string
  private closed = false

  constructor(options: { filePath: string; projectKey: string; now?: () => number; embeddingDimension?: number; embeddingModel?: string; embedding?: MemoryEmbeddingProvider }) {
    this.filePath = options.filePath
    this.projectKey = options.projectKey
    this.now = options.now ?? Date.now
    this.dimension = options.embeddingDimension ?? MEMORY_EMBEDDING_DIMENSION
    this.embed = options.embedding ?? hashEmbedding
    this.embeddingModel = options.embeddingModel ?? MEMORY_EMBEDDING_MODEL
    if (!Number.isInteger(this.dimension) || this.dimension < 8) throw new MemoryStoreError('向量维度必须是至少为 8 的整数。')
    mkdirSync(path.dirname(options.filePath), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(options.filePath, { allowExtension: true })
    this.db = db
    try {
      sqliteVec.load(db)
      db.enableLoadExtension(false)
    } catch (error) {
      try { db.close() } catch { /* 数据库可能已在打开失败时关闭 */ }
      throw new MemoryVectorExtensionError(`无法加载 sqlite-vec 扩展：${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL')
      try { chmodSync(options.filePath, 0o600) } catch { /* Windows ACLs and non-POSIX file systems do not use mode bits */ }
      this.migrate()
    } catch (error) {
      try { db.close() } catch { /* 数据库可能已在打开失败时关闭 */ }
      throw error
    }
  }

  /** Explicit migration entry; called on open and safe to call again. */
  migrate(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    const current = Number(row.user_version)
    if (current > MEMORY_SCHEMA_VERSION) throw new MemoryStoreError(`项目记忆数据库版本 ${current} 高于当前支持版本 ${MEMORY_SCHEMA_VERSION}。`)
    if (current === MEMORY_SCHEMA_VERSION) return current
    this.transaction(() => {
      // 工作历史已并入 memories，旧的开发期独立表不再保留
      if (current < 4) this.db.exec('DROP TABLE IF EXISTS work_histories')
      this.db.exec(`CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, project_key TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
        source_session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER)`)
      const columns = this.db.prepare('PRAGMA table_info(memories)').all()
      if (!columns.some(column => column.name === 'status')) {
        this.db.exec(`ALTER TABLE memories ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
          ALTER TABLE memories ADD COLUMN reason TEXT NOT NULL DEFAULT '';
          ALTER TABLE memories ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`)
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_revisions (
        memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
        snapshot TEXT NOT NULL, PRIMARY KEY (memory_id, revision))`)
      this.db.exec('CREATE INDEX IF NOT EXISTS memories_project_idx ON memories(project_key, deleted_at, updated_at DESC)')
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        memory_id UNINDEXED, title, summary, content, tags)`)
      if (current < 2) this.db.exec('DROP TABLE IF EXISTS memory_embeddings')
      this.createVectorTable()
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_vector_config (
        id INTEGER PRIMARY KEY CHECK (id = 1), model TEXT NOT NULL, dimension INTEGER NOT NULL,
        version INTEGER NOT NULL, generated_at INTEGER NOT NULL)`)
      if (current < 4) {
        this.writeVectorConfig()
        const rows = this.db.prepare('SELECT * FROM memories WHERE project_key = ? AND deleted_at IS NULL').all(this.projectKey) as unknown as MemoryRow[]
        for (const record of rows.map(recordOf)) this.writeEmbedding(record)
      }
      this.db.exec(`PRAGMA user_version = ${MEMORY_SCHEMA_VERSION}`)
    })
    return MEMORY_SCHEMA_VERSION
  }

  private createVectorTable(): void {
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
      memory_id TEXT PRIMARY KEY, embedding float[${this.dimension}] distance_metric=cosine,
      project_key TEXT, model TEXT, version INTEGER, kind TEXT)`)
  }

  private writeVectorConfig(): void {
    this.db.prepare('DELETE FROM memory_vector_config').run()
    this.db.prepare('INSERT INTO memory_vector_config(id, model, dimension, version, generated_at) VALUES (1, ?, ?, ?, ?)').run(this.embeddingModel, this.dimension, MEMORY_EMBEDDING_VERSION, this.now())
  }

  private vectorIndexMatchesCurrent(): boolean {
    const row = this.db.prepare('SELECT model, dimension, version FROM memory_vector_config WHERE id = 1').get() as { model: string; dimension: number; version: number } | undefined
    return row !== undefined && row.model === this.embeddingModel && Number(row.dimension) === this.dimension && Number(row.version) === MEMORY_EMBEDDING_VERSION
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const result = operation(); this.db.exec('COMMIT'); return result } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  private row(id: string): MemoryRow | undefined {
    return this.db.prepare('SELECT * FROM memories WHERE id = ? AND project_key = ? AND deleted_at IS NULL').get(id, this.projectKey) as MemoryRow | undefined
  }

  get(id: string): MemoryRecord | undefined {
    const row = this.row(id)
    return row === undefined ? undefined : recordOf(row)
  }

  previousRevision(id: string, revision: number): MemoryRecord | undefined {
    const row = this.db.prepare(`SELECT r.snapshot FROM memory_revisions r JOIN memories m ON m.id = r.memory_id
      WHERE m.project_key = ? AND m.deleted_at IS NULL AND r.memory_id = ? AND r.revision = ?`).get(this.projectKey, id, revision)
    return row ? JSON.parse(String(row.snapshot)) as MemoryRecord : undefined
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_key = ? AND deleted_at IS NULL').get(this.projectKey) as { count: number }
    return Number(row.count)
  }

  getOverview(): MemoryOverview {
    const tagRows = this.db.prepare("SELECT json_each.value AS tag, COUNT(DISTINCT memories.id) AS tag_count FROM memories, json_each(memories.tags) WHERE memories.project_key = ? AND memories.deleted_at IS NULL AND memories.status <> 'superseded' AND typeof(json_each.value) = 'text' AND trim(json_each.value) <> '' GROUP BY json_each.value ORDER BY tag_count DESC, json_each.value COLLATE NOCASE ASC").all(this.projectKey) as Array<{ tag: string; tag_count: number }>
    const untaggedRow = this.db.prepare("SELECT COUNT(*) AS count FROM memories WHERE project_key = ? AND deleted_at IS NULL AND status <> 'superseded' AND NOT EXISTS (SELECT 1 FROM json_each(memories.tags) WHERE typeof(json_each.value) = 'text' AND trim(json_each.value) <> '')").get(this.projectKey) as { count: number }
    return {
      total: Number(this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE project_key = ? AND deleted_at IS NULL AND status <> 'superseded'").get(this.projectKey)?.n),
      reviewCount: Number(this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE project_key = ? AND deleted_at IS NULL AND status IN ('needs_review', 'conflicted')").get(this.projectKey)?.n),
      tagCounts: tagRows.map(row => ({ tag: row.tag, count: Number(row.tag_count) })),
      untaggedCount: Number(untaggedRow.count),
    }
  }

  list(options: MemoryListOptions = {}): MemoryRecord[] {
    const where = ['deleted_at IS NULL', 'project_key = ?']
    const params: (string | number)[] = [this.projectKey]
    if (options.kind !== undefined) { where.push('kind = ?'); params.push(options.kind) }
    if (options.tag !== undefined) { where.push('EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)'); params.push(options.tag) }
    filterKnowledge(where, params, options)
    params.push(Math.max(1, Math.min(options.limit ?? 100, 500)))
    const rows = this.db.prepare(`SELECT * FROM memories m WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, created_at DESC, id ASC LIMIT ?`).all(...params) as unknown as MemoryRow[]
    return rows.map(recordOf)
  }

  private embeddingVector(text: string): Float32Array {
    const vector = this.embed(text, this.dimension)
    if (vector.length !== this.dimension) throw new MemoryStoreError('embedding 维度与声明不一致。')
    if (!vector.every(value => Number.isFinite(value))) throw new MemoryStoreError('embedding 包含非有限值。')
    return vector
  }

  private embeddingText(record: MemoryRecord): string {
    return `${record.title}\n${record.summary}\n${record.content}\n${record.tags.join(' ')}`
  }

  private writeEmbedding(record: MemoryRecord): boolean {
    const vector = this.embeddingVector(this.embeddingText(record))
    this.db.prepare('DELETE FROM memory_vec WHERE memory_id = ?').run(record.id)
    // 零范数没有余弦相似度，保留原文和全文索引但不写入向量
    if (vector.every(value => value === 0)) return false
    this.db.prepare('INSERT INTO memory_vec(memory_id, embedding, project_key, model, version, kind) VALUES (?, ?, ?, ?, CAST(? AS INTEGER), ?)').run(record.id, vectorBuffer(vector), this.projectKey, this.embeddingModel, MEMORY_EMBEDDING_VERSION, record.kind)
    return true
  }

  private writeFts(record: MemoryRecord): void {
    this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(record.id)
    this.db.prepare('INSERT INTO memory_fts(memory_id, title, summary, content, tags) VALUES (?, ?, ?, ?, ?)').run(record.id, record.title, record.summary, record.content, record.tags.join(' '))
  }

  private validateText(value: unknown, field: string): string {
    if (typeof value !== 'string' || value.trim() === '') throw new MemoryStoreError(`项目记忆的 ${field} 不能为空。`)
    return value.trim()
  }

  private writeRecord(input: MemoryWriteInput): MemoryRecord {
    if (!(MEMORY_KINDS as readonly string[]).includes(input.kind)) throw new MemoryStoreError('项目记忆类型无效。')
    const title = this.validateText(input.title, 'title')
    const content = this.validateText(input.content, 'content')
    const summary = input.summary?.trim() ?? content.slice(0, 160)
    const tags = [...new Set((input.tags ?? []).map(tag => tag.trim()).filter(Boolean))]
    const id = input.id ?? randomUUID()
    if (this.row(id) !== undefined) throw new MemoryStoreError(`项目记忆 ${id} 已存在。`)
    const timestamp = this.now()
    const status = input.status ?? 'active'
    const reason = input.reason?.trim() ?? ''
    if (status !== 'active' && !reason) throw new MemoryStoreError('待复核记忆必须写明疑点。')
    const record: MemoryRecord = {
      id, projectKey: this.projectKey, kind: input.kind, title, summary, content, tags, status, reason, revision: 1,
      ...(input.sourceSessionId === undefined ? {} : { sourceSessionId: input.sourceSessionId }), createdAt: timestamp, updatedAt: timestamp,
    }
    this.db.prepare(`INSERT INTO memories(id, project_key, kind, title, summary, content, tags, source_session_id, created_at, updated_at, status, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, this.projectKey, input.kind, title, summary, content, JSON.stringify(tags), record.sourceSessionId ?? null, timestamp, timestamp, status, reason)
    this.writeFts(record)
    this.writeEmbedding(record)
    return record
  }

  write(input: MemoryWriteInput): MemoryRecord {
    return this.transaction(() => {
      if (!input.id && !input.tags?.includes(WORK_HISTORY_TAG)) {
        const row = this.db.prepare(`SELECT * FROM memories m WHERE project_key = ? AND deleted_at IS NULL AND kind = ? AND content = ? AND title = ?
          AND NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?) ORDER BY updated_at DESC LIMIT 1`)
          .get(this.projectKey, input.kind, input.content.trim(), input.title.trim(), WORK_HISTORY_TAG) as MemoryRow | undefined
        if (row) return recordOf(row)
      }
      return this.writeRecord(input)
    })
  }

  replaceWorkHistories(inputs: readonly MemoryWriteInput[]): MemoryRecord[] {
    const previousList = this.list({ tag: WORK_HISTORY_TAG, limit: 500 })
    return this.transaction(() => {
      const timestamp = this.now()
      for (const record of previousList) {
        this.db.prepare('UPDATE memories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(timestamp, timestamp, record.id)
        this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(record.id)
        this.db.prepare('DELETE FROM memory_vec WHERE memory_id = ?').run(record.id)
      }
      return inputs.map(input => this.writeRecord(input))
    })
  }

  update(id: string, patch: MemoryUpdateInput): MemoryRecord {
    return this.transaction(() => this.updateRecord(id, patch))
  }

  private updateRecord(id: string, patch: MemoryUpdateInput): MemoryRecord {
    const previous = this.get(id)
    if (!previous) throw new MemoryStoreError(`项目记忆 ${id} 不存在。`)
    if (patch.revision !== undefined && patch.revision !== previous.revision) throw new MemoryStoreError(`项目记忆 ${id} 已变化，请重新读取。`)
    const kind = patch.kind ?? previous.kind
    if (!MEMORY_KINDS.includes(kind)) throw new MemoryStoreError('项目记忆类型无效。')
    const status = patch.status ?? previous.status
    if (!MEMORY_STATUSES.includes(status)) throw new MemoryStoreError('项目记忆状态无效。')
    const reason = patch.reason?.trim() ?? previous.reason
    if (status !== previous.status && !patch.reason?.trim()) throw new MemoryStoreError('变更状态必须说明依据。')
    const tags = patch.tags === undefined ? previous.tags : [...new Set(patch.tags.map(tag => tag.trim()).filter(Boolean))]
    const history = previous.tags.includes(WORK_HISTORY_TAG)
    if (history !== tags.includes(WORK_HISTORY_TAG) || (history && status !== 'active')) throw new MemoryStoreError('工作历史和项目知识不能互相转换。')
    const content = patch.content === undefined ? previous.content : this.validateText(patch.content, 'content')
    let title = patch.title === undefined ? previous.title : this.validateText(patch.title, 'title')
    let summary = patch.summary?.trim() ?? previous.summary
    if (content !== previous.content) {
      if (previous.title === previous.content && title === previous.title) title = content
      if (summary === previous.summary) summary = ''
    }
    const revision = previous.revision + 1
    const record = { ...previous, kind, title, summary, content, tags, status, reason, revision, updatedAt: this.now() }
    if (!history) {
      this.db.prepare('INSERT INTO memory_revisions (memory_id, revision, snapshot) VALUES (?, ?, ?)').run(id, previous.revision, JSON.stringify(previous))
    }
    this.db.prepare(`UPDATE memories SET kind = ?, title = ?, summary = ?, content = ?, tags = ?, status = ?, reason = ?, revision = ?, updated_at = ?
      WHERE id = ?`).run(kind, title, summary, content, JSON.stringify(tags), status, reason, revision, record.updatedAt, id)
    if (patch.content !== undefined || patch.kind !== undefined || patch.tags !== undefined || patch.title !== undefined || patch.summary !== undefined) {
      this.writeFts(record)
      this.writeEmbedding(record)
    }
    return record
  }

  // 研究期间任何一条依据有变化都放弃整批结论，不能只标记冲突的一方
  applyResearch(snapshot: readonly MemoryRecord[], conflicts: ReadonlyMap<string, string>): MemoryRecord[] | undefined {
    return this.transaction(() => {
      const current: MemoryRecord[] = []
      for (const original of snapshot) {
        const record = this.get(original.id)
        if (!record || record.revision !== original.revision || record.projectKey !== original.projectKey) return undefined
        current.push(record)
      }
      return current.map(record => {
        const reason = conflicts.get(record.id)
        if (!reason || record.status === 'conflicted' || record.status === 'superseded' || record.tags.includes(WORK_HISTORY_TAG)) return record
        return this.updateRecord(record.id, { status: 'conflicted', reason })
      })
    })
  }

  delete(id: string, revision?: number): boolean {
    return this.transaction(() => {
      const previous = this.get(id)
      if (!previous) return false
      if (revision !== undefined && revision !== previous.revision) throw new MemoryStoreError(`项目记忆 ${id} 已变化，请重新读取。`)
      const timestamp = this.now()
      this.db.prepare('UPDATE memories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(timestamp, timestamp, id)
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM memory_vec WHERE memory_id = ?').run(id)
      return true
    })
  }

  clear(): number {
    const count = (this.db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_key = ?').get(this.projectKey) as { count: number }).count
    this.transaction(() => {
      this.db.prepare('DELETE FROM memory_vec WHERE project_key = ?').run(this.projectKey)
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id IN (SELECT id FROM memories WHERE project_key = ?)').run(this.projectKey)
      this.db.prepare('DELETE FROM memories WHERE project_key = ?').run(this.projectKey)
    })
    return count
  }

  exportData(): MemoryExport {
    return { schemaVersion: MEMORY_SCHEMA_VERSION, projectKey: this.projectKey, exportedAt: this.now(), records: this.list({ limit: 500 }) }
  }

  listTransferRecords(includeWorkHistory: boolean): MemoryTransferRecordDto[] {
    const rows = this.db.prepare('SELECT * FROM memories WHERE project_key = ? ORDER BY created_at ASC, id ASC').all(this.projectKey) as unknown as MemoryRow[]
    const revisionRows = this.db.prepare(`SELECT r.memory_id, r.revision, r.snapshot FROM memory_revisions r
      JOIN memories m ON m.id = r.memory_id WHERE m.project_key = ? ORDER BY r.memory_id ASC, r.revision ASC`).all(this.projectKey) as unknown as Array<{ memory_id: string; revision: number; snapshot: string }>
    const revisionsByMemory = new Map<string, MemoryTransferRecordSnapshotDto[]>()
    for (const row of revisionRows) {
      let parsed: MemoryRecord
      try { parsed = JSON.parse(row.snapshot) as MemoryRecord } catch { throw new MemoryStoreError(`项目记忆 ${row.memory_id} 的修订快照损坏。`) }
      const snapshot = transferSnapshotOf(parsed)
      if (snapshot.id !== row.memory_id || snapshot.revision !== Number(row.revision)) throw new MemoryStoreError(`项目记忆 ${row.memory_id} 的修订快照无效。`)
      const snapshotList = revisionsByMemory.get(row.memory_id) ?? []
      snapshotList.push(snapshot)
      revisionsByMemory.set(row.memory_id, snapshotList)
    }
    const recordList: MemoryTransferRecordDto[] = []
    for (const row of rows) {
      const record = recordOf(row)
      const revisions = revisionsByMemory.get(record.id) ?? []
      if (!includeWorkHistory && (record.tags.includes(WORK_HISTORY_TAG) || revisions.some(item => item.tags.includes(WORK_HISTORY_TAG)))) continue
      recordList.push({ ...transferSnapshotOf(record), revisions })
    }
    return recordList
  }

  compareTransferRecords(records: readonly MemoryTransferRecordDto[]): MemoryTransferRecordComparison {
    const existingById = new Map(this.listTransferRecords(true).map(record => [record.id, record]))
    const conflictSamples: MemoryTransferPreviewRecordSampleDto[] = []
    const duplicateSamples: MemoryTransferPreviewRecordSampleDto[] = []
    let newCount = 0
    let duplicateCount = 0
    let conflictCount = 0
    for (const record of records) {
      const existing = existingById.get(record.id)
      if (existing === undefined) { newCount++; continue }
      if (transferRecordKey(existing) === transferRecordKey(record)) {
        duplicateCount++
        if (duplicateSamples.length < 10) duplicateSamples.push({ id: record.id, title: record.title, kind: record.kind, revision: record.revision })
        continue
      }
      conflictCount++
      if (conflictSamples.length < 10) conflictSamples.push({ id: record.id, title: record.title, kind: record.kind, revision: record.revision })
    }
    return { newCount, duplicateCount, conflictCount, conflictSamples, duplicateSamples }
  }

  importTransferRecords(records: readonly MemoryTransferRecordDto[]): MemoryTransferRecordImportResult {
    return this.transaction(() => {
      const existingById = new Map(this.listTransferRecords(true).map(record => [record.id, record]))
      const toInsert: MemoryTransferRecordDto[] = []
      let skippedDuplicates = 0
      let conflicts = 0
      const conflictRecordIds: string[] = []
      for (const record of records) {
        const existing = existingById.get(record.id)
        if (existing === undefined) {
          toInsert.push(record)
          existingById.set(record.id, record)
          continue
        }
        if (transferRecordKey(existing) === transferRecordKey(record)) { skippedDuplicates++; continue }
        conflicts++
        conflictRecordIds.push(record.id)
      }
      for (const record of toInsert) this.insertTransferRecord(record)
      return { added: toInsert.length, skippedDuplicates, conflicts, conflictRecordIds }
    })
  }

  private insertTransferRecord(record: MemoryTransferRecordDto): void {
    this.db.prepare(`INSERT INTO memories(id, project_key, kind, title, summary, content, tags, source_session_id, created_at, updated_at, deleted_at, status, reason, revision)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      record.id, this.projectKey, record.kind, record.title, record.summary, record.content, JSON.stringify(record.tags),
      record.sourceSessionId ?? null, record.createdAt, record.updatedAt, record.deletedAt ?? null, record.status, record.reason, record.revision,
    )
    for (const snapshot of record.revisions) {
      const storedSnapshot: MemoryRecord = { ...snapshot, projectKey: this.projectKey, tags: [...snapshot.tags] }
      this.db.prepare('INSERT INTO memory_revisions (memory_id, revision, snapshot) VALUES (?, ?, ?)').run(record.id, snapshot.revision, JSON.stringify(storedSnapshot))
    }
    if (record.deletedAt !== undefined) return
    const storedRecord: MemoryRecord = { ...record, projectKey: this.projectKey, tags: [...record.tags] }
    this.writeFts(storedRecord)
    this.writeEmbedding(storedRecord)
  }

  searchFullText(query: string, options: Omit<MemorySearchOptions, 'query'> = {}): MemoryHit[] {
    const tokens = query.match(/[\p{L}\p{N}_]+/gu) ?? []
    if (tokens.length === 0) return []
    const match = tokens.map(token => `"${token.replaceAll('"', '""')}"*`).join(' OR ')
    const where = ['memory_fts MATCH ?', 'm.deleted_at IS NULL', 'm.project_key = ?']
    const params: (string | number)[] = [match, this.projectKey]
    if (options.kind !== undefined) { where.push('m.kind = ?'); params.push(options.kind) }
    if (options.tag !== undefined) { where.push("EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)"); params.push(options.tag) }
    filterKnowledge(where, params, options)
    const limit = Math.max(1, Math.min(options.limit ?? 20, 100))
    params.push(limit)
    const rows = this.db.prepare(`SELECT m.*, bm25(memory_fts) AS rank FROM memory_fts JOIN memories m ON m.id = memory_fts.memory_id WHERE ${where.join(' AND ')} ORDER BY rank, m.updated_at DESC, m.id ASC LIMIT ?`).all(...params) as unknown as Array<MemoryRow & { rank: number }>
    const hits = rows.map(row => ({ record: recordOf(row), score: -row.rank }))
    // FTS5's unicode61 tokenizer treats a CJK sequence as one token; prefix matching covers its prefixes, not inner substrings. Scan the bounded candidate list so a partial Chinese keyword or tag still matches.
    if (hits.length >= limit) return hits
    const seen = new Set(hits.map(hit => hit.record.id))
    const needles = tokens.map(token => token.toLocaleLowerCase())
    for (const record of this.list({ ...options, limit: 500 })) {
      if (seen.has(record.id)) continue
      const haystack = [record.title, record.summary, record.content, record.tags.join(' ')].join('\n').toLocaleLowerCase()
      if (!needles.every(needle => haystack.includes(needle))) continue
      hits.push({ record, score: 0 })
      if (hits.length >= limit) break
    }
    return hits
  }

  searchVector(query: string, options: MemoryVectorSearchOptions = {}): MemoryHit[] {
    if (!this.vectorIndexMatchesCurrent()) return []
    const queryVector = this.embeddingVector(query)
    if (queryVector.every(value => value === 0)) return []
    const limit = Math.max(1, Math.min(options.limit ?? 10, 100))
    const queryBytes = vectorBuffer(queryVector)
    if (options.tag === undefined && !options.knowledgeOnly && !options.status) {
      const where = ['embedding MATCH ?', 'k = CAST(? AS INTEGER)', 'project_key = ?', 'model = ?', 'version = CAST(? AS INTEGER)']
      const params: (string | number | Uint8Array)[] = [queryBytes, limit, this.projectKey, this.embeddingModel, MEMORY_EMBEDDING_VERSION]
      if (options.kind !== undefined) { where.push('kind = ?'); params.push(options.kind) }
      const rows = this.db.prepare(`WITH nearest AS MATERIALIZED (
        SELECT memory_id, distance FROM memory_vec WHERE ${where.join(' AND ')}
      ) SELECT m.*, nearest.distance AS distance FROM nearest JOIN memories m ON m.id = nearest.memory_id
        WHERE m.project_key = ? AND m.deleted_at IS NULL
        ORDER BY nearest.distance ASC, m.updated_at DESC, m.id ASC`).all(...params, this.projectKey) as unknown as Array<MemoryRow & { distance: number }>
      return rows.map(row => ({ record: recordOf(row), score: Math.max(-1, Math.min(1, 1 - Number(row.distance))) }))
    }
    const where = ['v.project_key = ?', 'v.model = ?', 'v.version = CAST(? AS INTEGER)', 'm.project_key = ?', 'm.deleted_at IS NULL']
    const params: (string | number | Uint8Array)[] = [queryBytes, this.projectKey, this.embeddingModel, MEMORY_EMBEDDING_VERSION, this.projectKey]
    if (options.kind !== undefined) { where.push('v.kind = ?'); params.push(options.kind) }
    if (options.tag !== undefined) { where.push('EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)'); params.push(options.tag) }
    filterKnowledge(where, params, options)
    params.push(limit)
    const rows = this.db.prepare(`SELECT m.*, vec_distance_cosine(v.embedding, ?) AS distance
      FROM memory_vec v JOIN memories m ON m.id = v.memory_id
      WHERE ${where.join(' AND ')}
      ORDER BY distance ASC, m.updated_at DESC, m.id ASC LIMIT ?`).all(...params) as unknown as Array<MemoryRow & { distance: number }>
    return rows.map(row => ({ record: recordOf(row), score: Math.max(-1, Math.min(1, 1 - Number(row.distance))) }))
  }

  /** Rebuild every vector for the current local model after a model or dimension change. */
  reindexEmbeddings(): number {
    return this.transaction(() => {
      const records = (this.db.prepare('SELECT * FROM memories WHERE project_key = ? AND deleted_at IS NULL ORDER BY updated_at DESC, created_at DESC, id ASC').all(this.projectKey) as unknown as MemoryRow[]).map(recordOf)
      this.db.exec('DROP TABLE IF EXISTS memory_vec')
      this.createVectorTable()
      this.writeVectorConfig()
      let reindexed = 0
      for (const record of records) if (this.writeEmbedding(record)) reindexed++
      return reindexed
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
