import { mkdirSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import * as sqliteVec from 'sqlite-vec'
import { isWorkHistoryRecord, MEMORY_STATUSES, WORK_HISTORY_TAG, type MemoryStatus } from '../../shared/memory-contracts.ts'
import type { MemoryTransferPreviewRecordSampleDto, MemoryTransferRecordDto, MemoryTransferRecordSnapshotDto } from '../../shared/memory-transfer.ts'

export const MEMORY_SCHEMA_VERSION = 7
export const MEMORY_EMBEDDING_MODEL = 'dsh-tools-hash-embedding-v1'
export const MEMORY_EMBEDDING_DIMENSION = 256
export const MEMORY_EMBEDDING_VERSION = 1
export const MEMORY_KINDS = ['fact', 'decision', 'preference', 'reference', 'note', 'work-history'] as const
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
  readonly kinds?: readonly MemoryKind[]
  readonly tag?: string
  readonly limit?: number
  readonly offset?: number
  readonly status?: MemoryStatus
  readonly knowledgeOnly?: boolean
}
export interface MemoryHit { readonly record: MemoryRecord; readonly score: number }
export interface MemorySearchOptions extends MemoryListOptions { readonly query: string }
export type MemoryVectorSearchOptions = MemoryListOptions
export interface MemoryTagCount { readonly tag: string; readonly count: number }
export interface MemoryOverview { readonly reviewCount?: number; readonly total: number; readonly tagCounts: readonly MemoryTagCount[]; readonly untaggedCount: number }

export interface MemoryMaintenanceChange {
  readonly seq: number
  readonly kind: 'record' | 'full'
  readonly recordId: string | null
  readonly revision: number | null
  readonly createdAt: number
}

export interface MemoryMaintenanceReviewState {
  readonly cursor: number
  readonly initialized: boolean
}

export interface MemoryMaintenanceReviewQueueItem {
  readonly seq: number
  readonly recordId: string
  readonly revision: number
  readonly source: 'initial' | 'full' | 'record'
  readonly createdAt: number
}

export const MEMORY_MAINTENANCE_LINK_KINDS = ['moved_to', 'duplicate_of', 'superseded_by', 'conflict_with'] as const
export type MemoryMaintenanceLinkKind = typeof MEMORY_MAINTENANCE_LINK_KINDS[number]

export interface MemoryMaintenanceLink {
  readonly id: string
  readonly kind: MemoryMaintenanceLinkKind
  readonly sourceRecordId: string
  readonly sourceRevision: number
  readonly targetProjectKey: string
  readonly targetRecordId: string
  readonly targetRevision: number
  readonly taskId: string
  readonly reason: string
  readonly createdAt: number
}

export interface MemoryMaintenanceLinkInput {
  readonly id?: string
  readonly kind: MemoryMaintenanceLinkKind
  readonly sourceRecordId: string
  readonly sourceRevision: number
  readonly targetProjectKey: string
  readonly targetRecordId: string
  readonly targetRevision: number
  readonly taskId: string
  readonly reason: string
}

export interface MemoryMaintenanceRecordUpdate {
  readonly recordId: string
  readonly revision: number
  readonly patch: Omit<MemoryUpdateInput, 'revision'>
}

export interface MemoryMaintenanceChanges {
  readonly updates?: readonly MemoryMaintenanceRecordUpdate[]
  readonly links?: readonly MemoryMaintenanceLinkInput[]
}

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

function appendKindFilter(where: string[], params: (string | number | Uint8Array)[], options: Pick<MemoryListOptions, 'kind' | 'kinds'>, column = 'kind'): void {
  const kinds = options.kinds ?? (options.kind === undefined ? undefined : [options.kind])
  if (kinds === undefined) return
  if (kinds.length === 0) { where.push('0 = 1'); return }
  where.push(`${column} IN (${kinds.map(() => '?').join(', ')})`)
  for (const kind of kinds) params.push(kind)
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
  private readonly onChange: ((projectKey: string) => void) | undefined
  private closed = false

  constructor(options: { filePath: string; projectKey: string; now?: () => number; embeddingDimension?: number; embeddingModel?: string; embedding?: MemoryEmbeddingProvider; onChange?: (projectKey: string) => void }) {
    this.filePath = options.filePath
    this.projectKey = options.projectKey
    this.now = options.now ?? Date.now
    this.dimension = options.embeddingDimension ?? MEMORY_EMBEDDING_DIMENSION
    this.embed = options.embedding ?? hashEmbedding
    this.embeddingModel = options.embeddingModel ?? MEMORY_EMBEDDING_MODEL
    this.onChange = options.onChange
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
    if (current === MEMORY_SCHEMA_VERSION) {
      this.ensureMaintenanceReviewQueueSchema()
      this.ensureUpgradeMaintenanceSchema()
      return current
    }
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
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_maintenance_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('record', 'full')),
        record_id TEXT,
        revision INTEGER,
        created_at INTEGER NOT NULL)`)
      this.db.exec('CREATE INDEX IF NOT EXISTS memory_maintenance_changes_seq ON memory_maintenance_changes(seq)')
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_maintenance_review_state (
        id INTEGER PRIMARY KEY CHECK (id = 1), cursor INTEGER NOT NULL DEFAULT 0,
        initialized INTEGER NOT NULL DEFAULT 0 CHECK (initialized IN (0, 1)))`)
      this.db.exec('INSERT OR IGNORE INTO memory_maintenance_review_state(id, cursor, initialized) VALUES (1, 0, 0)')
      this.ensureMaintenanceReviewQueueSchema()
      this.db.exec(`CREATE TABLE IF NOT EXISTS memory_maintenance_links (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('moved_to', 'duplicate_of', 'superseded_by', 'conflict_with')),
        source_record_id TEXT NOT NULL, source_revision INTEGER NOT NULL, target_project_key TEXT NOT NULL,
        target_record_id TEXT NOT NULL, target_revision INTEGER NOT NULL, task_id TEXT NOT NULL,
        reason TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE(kind, source_record_id, target_project_key, target_record_id))`)
      this.db.exec('CREATE INDEX IF NOT EXISTS memory_maintenance_links_source ON memory_maintenance_links(source_record_id)')
      this.ensureUpgradeMaintenanceSchema()
      if (current < 7) this.migrateWorkHistoryKind()
      this.db.exec(`PRAGMA user_version = ${MEMORY_SCHEMA_VERSION}`)
    })
    return MEMORY_SCHEMA_VERSION
  }

  private ensureMaintenanceReviewQueueSchema(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS memory_maintenance_review_queue (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('initial', 'full', 'record')),
      created_at INTEGER NOT NULL)`)
    this.db.exec('CREATE INDEX IF NOT EXISTS memory_maintenance_review_queue_seq ON memory_maintenance_review_queue(seq)')
  }

  private ensureUpgradeMaintenanceSchema(): void {
    this.db.exec(`CREATE TABLE IF NOT EXISTS memory_upgrade_maintenance (
      id INTEGER PRIMARY KEY CHECK (id = 1), pending INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)))`)
  }

  private migrateWorkHistoryKind(): void {
    const legacy = this.db.prepare(`SELECT id, tags FROM memories WHERE kind <> 'work-history'
      AND EXISTS (SELECT 1 FROM json_each(memories.tags) WHERE json_each.value = ?)`).all(WORK_HISTORY_TAG) as Array<{ id: string; tags: string }>
    if (legacy.length === 0) return
    const updateMemory = this.db.prepare("UPDATE memories SET kind = 'work-history' WHERE id = ?")
    for (const row of legacy) updateMemory.run(row.id)
    const snapshots = this.db.prepare('SELECT rowid, snapshot FROM memory_revisions').all() as Array<{ rowid: number; snapshot: string }>
    const updateSnapshot = this.db.prepare('UPDATE memory_revisions SET snapshot = ? WHERE rowid = ?')
    for (const row of snapshots) {
      try {
        const snapshot = JSON.parse(row.snapshot) as { kind?: unknown; tags?: unknown }
        if (snapshot.kind !== 'work-history' && Array.isArray(snapshot.tags) && snapshot.tags.includes(WORK_HISTORY_TAG)) {
          snapshot.kind = 'work-history'
          updateSnapshot.run(JSON.stringify(snapshot), row.rowid)
        }
      } catch { /* 损坏的历史快照保持原样 */ }
    }
    for (const row of legacy) {
      const memory = this.db.prepare('SELECT * FROM memories WHERE id = ? AND deleted_at IS NULL').get(row.id) as MemoryRow | undefined
      if (memory !== undefined) this.writeEmbedding(recordOf(memory))
    }
    this.db.prepare('INSERT INTO memory_upgrade_maintenance(id, pending) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET pending = 1').run()
    this.requestMaintenanceFullReview()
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

  count(options: MemoryListOptions = {}): number {
    const where = ['deleted_at IS NULL', 'project_key = ?']
    const params: (string | number)[] = [this.projectKey]
    appendKindFilter(where, params, options)
    if (options.tag !== undefined) { where.push('EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)'); params.push(options.tag) }
    filterKnowledge(where, params, options)
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM memories m WHERE ${where.join(' AND ')}`).get(...params) as { count: number }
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
    appendKindFilter(where, params, options)
    if (options.tag !== undefined) { where.push('EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)'); params.push(options.tag) }
    filterKnowledge(where, params, options)
    params.push(Math.max(1, Math.min(options.limit ?? 100, 500)))
    params.push(Math.max(0, Math.trunc(options.offset ?? 0)))
    const rows = this.db.prepare(`SELECT * FROM memories m WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, created_at DESC, id ASC LIMIT ? OFFSET ?`).all(...params) as unknown as MemoryRow[]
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
    const workHistory = input.kind === 'work-history' || tags.includes(WORK_HISTORY_TAG)
    const kind: MemoryKind = workHistory ? 'work-history' : input.kind
    if (workHistory && !tags.includes(WORK_HISTORY_TAG)) tags.push(WORK_HISTORY_TAG)
    const id = input.id ?? randomUUID()
    if (this.row(id) !== undefined) throw new MemoryStoreError(`项目记忆 ${id} 已存在。`)
    const timestamp = this.now()
    const status = input.status ?? 'active'
    const reason = input.reason?.trim() ?? ''
    if (status !== 'active' && !reason) throw new MemoryStoreError('待复核记忆必须写明疑点。')
    const record: MemoryRecord = {
      id, projectKey: this.projectKey, kind, title, summary, content, tags, status, reason, revision: 1,
      ...(input.sourceSessionId === undefined ? {} : { sourceSessionId: input.sourceSessionId }), createdAt: timestamp, updatedAt: timestamp,
    }
    this.db.prepare(`INSERT INTO memories(id, project_key, kind, title, summary, content, tags, source_session_id, created_at, updated_at, status, reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, this.projectKey, kind, title, summary, content, JSON.stringify(tags), record.sourceSessionId ?? null, timestamp, timestamp, status, reason)
    this.writeFts(record)
    this.writeEmbedding(record)
    return record
  }

  write(input: MemoryWriteInput): MemoryRecord {
    let inserted = false
    const record = this.transaction(() => {
      if (!input.id && input.kind !== 'work-history' && !input.tags?.includes(WORK_HISTORY_TAG)) {
        const row = this.db.prepare(`SELECT * FROM memories m WHERE project_key = ? AND deleted_at IS NULL AND kind = ? AND content = ? AND title = ?
          AND NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?) ORDER BY updated_at DESC LIMIT 1`)
          .get(this.projectKey, input.kind, input.content.trim(), input.title.trim(), WORK_HISTORY_TAG) as MemoryRow | undefined
        if (row) return recordOf(row)
      }
      const written = this.writeRecord(input)
      inserted = true
      this.noteRecordMaintenanceChange(written)
      return written
    })
    if (inserted) this.notifyMaintenanceChange()
    return record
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
    const record = this.transaction(() => this.updateRecord(id, patch))
    this.notifyMaintenanceChange()
    return record
  }

  private updateRecord(id: string, patch: MemoryUpdateInput, trackReviewChange = true): MemoryRecord {
    const previous = this.get(id)
    if (!previous) throw new MemoryStoreError(`项目记忆 ${id} 不存在。`)
    if (patch.revision !== undefined && patch.revision !== previous.revision) throw new MemoryStoreError(`项目记忆 ${id} 已变化，请重新读取。`)
    const kind = patch.kind ?? previous.kind
    if (!MEMORY_KINDS.includes(kind)) throw new MemoryStoreError('项目记忆类型无效。')
    const status = patch.status ?? previous.status
    if (!MEMORY_STATUSES.includes(status)) throw new MemoryStoreError('项目记忆状态无效。')
    const reason = patch.reason?.trim() ?? previous.reason
    if (status !== previous.status && !patch.reason?.trim()) throw new MemoryStoreError('变更状态必须说明依据。')
    const tags = patch.tags === undefined ? [...previous.tags] : [...new Set(patch.tags.map(tag => tag.trim()).filter(Boolean))]
    const history = isWorkHistoryRecord(previous)
    const nextHistory = kind === 'work-history' || tags.includes(WORK_HISTORY_TAG)
    if (history !== nextHistory || (history && status !== 'active')) throw new MemoryStoreError('工作历史和项目知识不能互相转换。')
    if (nextHistory && !tags.includes(WORK_HISTORY_TAG)) tags.push(WORK_HISTORY_TAG)
    const content = patch.content === undefined ? previous.content : this.validateText(patch.content, 'content')
    let title = patch.title === undefined ? previous.title : this.validateText(patch.title, 'title')
    let summary = patch.summary?.trim() ?? previous.summary
    if (content !== previous.content) {
      if (previous.title === previous.content && title === previous.title) title = content
      if (summary === previous.summary) summary = ''
    }
    const revision = previous.revision + 1
    const record: MemoryRecord = { ...previous, kind: nextHistory ? 'work-history' : kind, title, summary, content, tags, status, reason, revision, updatedAt: this.now() }
    if (!history) {
      this.db.prepare('INSERT INTO memory_revisions (memory_id, revision, snapshot) VALUES (?, ?, ?)').run(id, previous.revision, JSON.stringify(previous))
    }
    this.db.prepare(`UPDATE memories SET kind = ?, title = ?, summary = ?, content = ?, tags = ?, status = ?, reason = ?, revision = ?, updated_at = ?
      WHERE id = ?`).run(record.kind, title, summary, content, JSON.stringify(tags), status, reason, revision, record.updatedAt, id)
    if (patch.content !== undefined || patch.kind !== undefined || patch.tags !== undefined || patch.title !== undefined || patch.summary !== undefined) {
      this.writeFts(record)
      this.writeEmbedding(record)
    }
    if (trackReviewChange) this.noteRecordMaintenanceChange(record)
    return record
  }

  // 研究期间任何一条依据有变化都放弃整批结论，不能只标记冲突的一方
  applyResearch(snapshot: readonly MemoryRecord[], conflicts: ReadonlyMap<string, string>): MemoryRecord[] | undefined {
    const result = this.transaction(() => {
      const current: MemoryRecord[] = []
      for (const original of snapshot) {
        const record = this.get(original.id)
        if (!record || record.revision !== original.revision || record.projectKey !== original.projectKey) return undefined
        current.push(record)
      }
      return current.map(record => {
        const reason = conflicts.get(record.id)
        if (!reason || record.status === 'conflicted' || record.status === 'superseded' || isWorkHistoryRecord(record)) return record
        return this.updateRecord(record.id, { status: 'conflicted', reason })
      })
    })
    if (result !== undefined) this.notifyMaintenanceChange()
    return result
  }

  delete(id: string, revision?: number): boolean {
    let deleted = false
    const result = this.transaction(() => {
      const previous = this.get(id)
      if (!previous) return false
      if (revision !== undefined && revision !== previous.revision) throw new MemoryStoreError(`项目记忆 ${id} 已变化，请重新读取。`)
      const timestamp = this.now()
      this.db.prepare('UPDATE memories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(timestamp, timestamp, id)
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM memory_vec WHERE memory_id = ?').run(id)
      this.noteMaintenanceChange('record', previous.id, previous.revision)
      deleted = true
      return true
    })
    if (deleted) this.notifyMaintenanceChange()
    return result
  }

  clear(): number {
    const count = (this.db.prepare('SELECT COUNT(*) AS count FROM memories WHERE project_key = ?').get(this.projectKey) as { count: number }).count
    this.transaction(() => {
      this.db.prepare('DELETE FROM memory_vec WHERE project_key = ?').run(this.projectKey)
      this.db.prepare('DELETE FROM memory_fts WHERE memory_id IN (SELECT id FROM memories WHERE project_key = ?)').run(this.projectKey)
      this.db.prepare('DELETE FROM memories WHERE project_key = ?').run(this.projectKey)
      if (count > 0) this.noteMaintenanceChange('full')
    })
    if (count > 0) this.notifyMaintenanceChange()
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
      if (!includeWorkHistory && (isWorkHistoryRecord(record) || revisions.some(item => item.tags.includes(WORK_HISTORY_TAG)))) continue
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
    const result = this.transaction(() => {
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
      for (const record of toInsert) {
        this.insertTransferRecord(record)
        if (!record.deletedAt && !isWorkHistoryRecord(record)) this.noteMaintenanceChange('record', record.id, record.revision)
      }
      return { added: toInsert.length, skippedDuplicates, conflicts, conflictRecordIds }
    })
    if (result.added > 0) this.notifyMaintenanceChange()
    return result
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
    appendKindFilter(where, params, options, 'm.kind')
    if (options.tag !== undefined) { where.push("EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)"); params.push(options.tag) }
    filterKnowledge(where, params, options)
    const limit = Math.max(1, Math.min(options.limit ?? 20, 500))
    params.push(limit)
    const rows = this.db.prepare(`SELECT m.*, bm25(memory_fts) AS rank FROM memory_fts JOIN memories m ON m.id = memory_fts.memory_id WHERE ${where.join(' AND ')} ORDER BY rank, m.updated_at DESC, m.id ASC LIMIT ?`).all(...params) as unknown as Array<MemoryRow & { rank: number }>
    const hits = rows.map(row => ({ record: recordOf(row), score: -row.rank }))
    // FTS5's unicode61 tokenizer treats a CJK sequence as one token; prefix matching covers its prefixes, not inner substrings. Scan the bounded candidate list so a partial Chinese keyword or tag still matches.
    if (hits.length >= limit) return hits
    const seen = new Set(hits.map(hit => hit.record.id))
    const needles = tokens.map(token => token.toLocaleLowerCase())
    for (const record of this.list({ ...options, limit: 500, offset: 0 })) {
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
    const limit = Math.max(1, Math.min(options.limit ?? 10, 500))
    const queryBytes = vectorBuffer(queryVector)
    if (options.tag === undefined && !options.knowledgeOnly && !options.status) {
      const where = ['embedding MATCH ?', 'k = CAST(? AS INTEGER)', 'project_key = ?', 'model = ?', 'version = CAST(? AS INTEGER)']
      const params: (string | number | Uint8Array)[] = [queryBytes, limit, this.projectKey, this.embeddingModel, MEMORY_EMBEDDING_VERSION]
      appendKindFilter(where, params, options)
      const rows = this.db.prepare(`WITH nearest AS MATERIALIZED (
        SELECT memory_id, distance FROM memory_vec WHERE ${where.join(' AND ')}
      ) SELECT m.*, nearest.distance AS distance FROM nearest JOIN memories m ON m.id = nearest.memory_id
        WHERE m.project_key = ? AND m.deleted_at IS NULL
        ORDER BY nearest.distance ASC, m.updated_at DESC, m.id ASC`).all(...params, this.projectKey) as unknown as Array<MemoryRow & { distance: number }>
      return rows.map(row => ({ record: recordOf(row), score: Math.max(-1, Math.min(1, 1 - Number(row.distance))) }))
    }
    const where = ['v.project_key = ?', 'v.model = ?', 'v.version = CAST(? AS INTEGER)', 'm.project_key = ?', 'm.deleted_at IS NULL']
    const params: (string | number | Uint8Array)[] = [queryBytes, this.projectKey, this.embeddingModel, MEMORY_EMBEDDING_VERSION, this.projectKey]
    appendKindFilter(where, params, options, 'v.kind')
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

  private noteMaintenanceChange(kind: 'record' | 'full', recordId: string | null = null, revision: number | null = null): void {
    this.db.prepare("INSERT INTO memory_maintenance_changes(kind, record_id, revision, created_at) VALUES (?, ?, ?, ?)")
      .run(kind, recordId, revision, this.now())
  }

  private noteRecordMaintenanceChange(record: MemoryRecord): void {
    if (isWorkHistoryRecord(record)) return
    this.noteMaintenanceChange('record', record.id, record.revision)
  }

  private notifyMaintenanceChange(): void {
    if (this.onChange === undefined) return
    try { this.onChange(this.projectKey) } catch { /* 订阅方的错误不能破坏记忆写入 */ }
  }

  hasPendingUpgradeMaintenance(): boolean {
    const row = this.db.prepare('SELECT pending FROM memory_upgrade_maintenance WHERE id = 1').get() as { pending: number } | undefined
    return Number(row?.pending) === 1
  }

  clearPendingUpgradeMaintenance(): void {
    this.db.prepare('UPDATE memory_upgrade_maintenance SET pending = 0 WHERE id = 1').run()
  }

  getMaintenanceReviewState(): MemoryMaintenanceReviewState {
    const row = this.db.prepare("SELECT cursor, initialized FROM memory_maintenance_review_state WHERE id = 1").get() as { cursor: number; initialized: number } | undefined
    if (row === undefined) return { cursor: 0, initialized: false }
    return { cursor: Number(row.cursor), initialized: Number(row.initialized) === 1 }
  }

  hasPendingMaintenanceReview(): boolean {
    const state = this.getMaintenanceReviewState()
    if (!state.initialized) {
      const legacy = this.db.prepare("SELECT 1 AS found FROM memories m WHERE m.project_key = ? AND m.deleted_at IS NULL AND m.status <> 'superseded' AND NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?) LIMIT 1")
        .get(this.projectKey, WORK_HISTORY_TAG)
      if (legacy !== undefined) return true
    }
    const queued = this.db.prepare('SELECT 1 AS found FROM memory_maintenance_review_queue LIMIT 1').get()
    if (queued !== undefined) return true
    const pending = this.db.prepare("SELECT 1 AS found FROM memory_maintenance_changes WHERE seq > ? LIMIT 1").get(state.cursor)
    return pending !== undefined
  }

  /** 把初次全量、显式全量和未消费的 record 变更物化为持久队列；同一条记录只保留一项 */
  prepareMaintenanceReviewQueue(): void {
    this.transaction(() => {
      const state = this.getMaintenanceReviewState()
      if (!state.initialized) this.queueAllMaintenanceReviewRecords('initial')
      const changes = this.db.prepare('SELECT seq, kind, record_id FROM memory_maintenance_changes WHERE seq > ? ORDER BY seq ASC')
        .all(state.cursor) as unknown as Array<{ seq: number; kind: string; record_id: string | null }>
      const latestSeq = changes.length === 0 ? state.cursor : Number(changes[changes.length - 1]!.seq)
      if (changes.some(change => change.kind === 'full')) {
        this.queueAllMaintenanceReviewRecords('full')
      } else {
        for (const change of changes) {
          if (change.kind !== 'record' || change.record_id === null) continue
          const record = this.get(change.record_id)
          if (record === undefined || isWorkHistoryRecord(record) || record.status === 'superseded') {
            this.db.prepare('DELETE FROM memory_maintenance_review_queue WHERE record_id = ?').run(change.record_id)
            continue
          }
          this.db.prepare(`INSERT INTO memory_maintenance_review_queue(record_id, revision, source, created_at) VALUES (?, ?, 'record', ?)
            ON CONFLICT(record_id) DO UPDATE SET revision = excluded.revision,
              source = CASE WHEN memory_maintenance_review_queue.source IN ('initial', 'full') THEN memory_maintenance_review_queue.source ELSE 'record' END`)
            .run(record.id, record.revision, this.now())
        }
      }
      this.db.prepare('UPDATE memory_maintenance_review_state SET cursor = ?, initialized = 1 WHERE id = 1').run(latestSeq)
    })
  }

  private queueAllMaintenanceReviewRecords(source: 'initial' | 'full'): void {
    this.db.prepare('DELETE FROM memory_maintenance_review_queue').run()
    this.db.prepare(`INSERT INTO memory_maintenance_review_queue(record_id, revision, source, created_at)
      SELECT id, revision, ?, ? FROM memories m
      WHERE m.project_key = ? AND m.deleted_at IS NULL AND m.status <> 'superseded'
        AND NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)
      ORDER BY m.created_at ASC, m.id ASC`).run(source, this.now(), this.projectKey, WORK_HISTORY_TAG)
  }

  listMaintenanceReviewQueue(limit: number = 80): MemoryMaintenanceReviewQueueItem[] {
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 500))
    const rows = this.db.prepare('SELECT seq, record_id, revision, source, created_at FROM memory_maintenance_review_queue ORDER BY seq ASC LIMIT ?')
      .all(safeLimit) as unknown as Array<{ seq: number; record_id: string; revision: number; source: string; created_at: number }>
    return rows.map(row => ({
      seq: Number(row.seq), recordId: row.record_id, revision: Number(row.revision),
      source: row.source as MemoryMaintenanceReviewQueueItem['source'], createdAt: Number(row.created_at),
    }))
  }

  removeMaintenanceReviewQueue(seqList: readonly number[]): void {
    if (seqList.length === 0) return
    this.transaction(() => {
      const statement = this.db.prepare('DELETE FROM memory_maintenance_review_queue WHERE seq = ?')
      for (const seq of seqList) {
        if (!Number.isSafeInteger(seq)) throw new MemoryStoreError('维护队列条目标识无效。')
        statement.run(seq)
      }
    })
  }

  /** 供增量批次挑选少量对照；不经过按展示排序并截断 500 条的 list */
  listMaintenanceReviewContextRecords(): MemoryRecord[] {
    const rows = this.db.prepare(`SELECT m.* FROM memories m
      WHERE m.project_key = ? AND m.deleted_at IS NULL AND m.status <> 'superseded'
        AND NOT EXISTS (SELECT 1 FROM json_each(m.tags) WHERE json_each.value = ?)
      ORDER BY m.updated_at DESC, m.created_at DESC, m.id ASC`).all(this.projectKey, WORK_HISTORY_TAG) as unknown as MemoryRow[]
    return rows.map(recordOf)
  }

  listMaintenanceReviewChanges(afterSeq: number, limit: number = 200): MemoryMaintenanceChange[] {
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) throw new MemoryStoreError('维护游标必须是非负整数。')
    const safeLimit = Math.max(1, Math.min(Math.trunc(limit), 500))
    const rows = this.db.prepare("SELECT seq, kind, record_id, revision, created_at FROM memory_maintenance_changes WHERE seq > ? ORDER BY seq ASC LIMIT ?")
      .all(afterSeq, safeLimit) as unknown as Array<{ seq: number; kind: string; record_id: string | null; revision: number | null; created_at: number }>
    return rows.map(row => ({
      seq: Number(row.seq), kind: row.kind as 'record' | 'full', recordId: row.record_id,
      revision: row.revision === null ? null : Number(row.revision), createdAt: Number(row.created_at),
    }))
  }

  latestMaintenanceChangeSeq(): number {
    const row = this.db.prepare("SELECT MAX(seq) AS seq FROM memory_maintenance_changes").get() as { seq: number | null } | undefined
    return Number(row?.seq ?? 0)
  }

  advanceMaintenanceReviewCursor(cursor: number): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new MemoryStoreError('维护游标必须是非负整数。')
    const latest = this.latestMaintenanceChangeSeq()
    const bounded = Math.min(cursor, latest)
    this.transaction(() => {
      this.db.prepare("UPDATE memory_maintenance_review_state SET cursor = CASE WHEN cursor < ? THEN ? ELSE cursor END, initialized = 1 WHERE id = 1")
        .run(bounded, bounded)
    })
  }

  requestMaintenanceFullReview(): number {
    const result = this.db.prepare("INSERT INTO memory_maintenance_changes(kind, record_id, revision, created_at) VALUES ('full', NULL, NULL, ?)").run(this.now())
    return Number(result.lastInsertRowid)
  }

  writeMaintenanceRecord(input: MemoryWriteInput): MemoryRecord {
    return this.transaction(() => this.writeRecord(input))
  }

  applyMaintenanceChanges(changes: MemoryMaintenanceChanges): MemoryRecord[] {
    return this.transaction(() => {
      const updated: MemoryRecord[] = []
      for (const change of changes.updates ?? []) {
        updated.push(this.updateRecord(change.recordId, { ...change.patch, revision: change.revision }, false))
      }
      for (const link of changes.links ?? []) this.insertMaintenanceLink(link)
      return updated
    })
  }

  private insertMaintenanceLink(input: MemoryMaintenanceLinkInput): MemoryMaintenanceLink {
    if (!MEMORY_MAINTENANCE_LINK_KINDS.includes(input.kind)) throw new MemoryStoreError('维护关联类型无效。')
    if (input.reason.trim() === '') throw new MemoryStoreError('维护关联必须说明依据。')
    const id = input.id ?? randomUUID()
    this.db.prepare("INSERT OR IGNORE INTO memory_maintenance_links(id, kind, source_record_id, source_revision, target_project_key, target_record_id, target_revision, task_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, input.kind, input.sourceRecordId, input.sourceRevision, input.targetProjectKey, input.targetRecordId,
      input.targetRevision, input.taskId, input.reason.trim(), this.now(),
    )
    const row = this.db.prepare("SELECT * FROM memory_maintenance_links WHERE kind = ? AND source_record_id = ? AND target_project_key = ? AND target_record_id = ?").get(input.kind, input.sourceRecordId, input.targetProjectKey, input.targetRecordId) as unknown as {
      id: string; kind: MemoryMaintenanceLinkKind; source_record_id: string; source_revision: number; target_project_key: string
      target_record_id: string; target_revision: number; task_id: string; reason: string; created_at: number
    }
    return {
      id: row.id, kind: row.kind, sourceRecordId: row.source_record_id, sourceRevision: Number(row.source_revision),
      targetProjectKey: row.target_project_key, targetRecordId: row.target_record_id, targetRevision: Number(row.target_revision),
      taskId: row.task_id, reason: row.reason, createdAt: Number(row.created_at),
    }
  }

  addMaintenanceLink(input: MemoryMaintenanceLinkInput): MemoryMaintenanceLink {
    return this.transaction(() => this.insertMaintenanceLink(input))
  }

  listMaintenanceLinks(filter: { recordId?: string; kind?: MemoryMaintenanceLinkKind } = {}): MemoryMaintenanceLink[] {
    const where = ['1 = 1']
    const params: string[] = []
    if (filter.recordId !== undefined) { where.push("source_record_id = ?"); params.push(filter.recordId) }
    if (filter.kind !== undefined) { where.push("kind = ?"); params.push(filter.kind) }
    const rows = this.db.prepare("SELECT * FROM memory_maintenance_links WHERE " + where.join(" AND ") + " ORDER BY created_at ASC, id ASC").all(...params) as unknown as Array<{
      id: string; kind: MemoryMaintenanceLinkKind; source_record_id: string; source_revision: number; target_project_key: string
      target_record_id: string; target_revision: number; task_id: string; reason: string; created_at: number
    }>
    return rows.map(row => ({
      id: row.id, kind: row.kind, sourceRecordId: row.source_record_id, sourceRevision: Number(row.source_revision),
      targetProjectKey: row.target_project_key, targetRecordId: row.target_record_id, targetRevision: Number(row.target_revision),
      taskId: row.task_id, reason: row.reason, createdAt: Number(row.created_at),
    }))
  }

  /** 只撤销维护动作刚创建、未被修改的副本，用于目标先写后来源 CAS 失败的补偿。 */
  rollbackMaintenanceInsert(id: string, expectedRevision: number): boolean {
    return this.transaction(() => {
      const row = this.row(id)
      if (row === undefined || Number(row.revision) !== expectedRevision) return false
      const linked = this.db.prepare("SELECT 1 AS found FROM memory_maintenance_links WHERE source_record_id = ? LIMIT 1").get(id)
      if (linked !== undefined) return false
      this.db.prepare("DELETE FROM memory_fts WHERE memory_id = ?").run(id)
      this.db.prepare("DELETE FROM memory_vec WHERE memory_id = ?").run(id)
      this.db.prepare("DELETE FROM memory_revisions WHERE memory_id = ?").run(id)
      this.db.prepare("DELETE FROM memories WHERE id = ? AND project_key = ?").run(id, this.projectKey)
      return true
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
