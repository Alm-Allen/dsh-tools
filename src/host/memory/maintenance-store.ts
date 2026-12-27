import { chmodSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dshHomeDir } from '../home.ts'
import { memoryStorageDir } from './project-root.ts'

export const MEMORY_MAINTENANCE_SCHEMA_VERSION = 1
export const MEMORY_MAINTENANCE_DEFAULT_MAX_ATTEMPTS = 4
export const MEMORY_MAINTENANCE_DEFAULT_LEASE_MS = 300_000
export const MEMORY_MAINTENANCE_RETRY_BASE_MS = 30_000
export const MEMORY_MAINTENANCE_RETRY_MAX_MS = 3_600_000

export const MEMORY_MAINTENANCE_TASK_STATUSES = ['pending', 'running', 'waiting_user', 'completed', 'failed', 'cancelled'] as const
export type MemoryMaintenanceTaskStatus = typeof MEMORY_MAINTENANCE_TASK_STATUSES[number]

export const MEMORY_MAINTENANCE_QUESTION_STATES = ['open', 'answered', 'cancelled'] as const
export type MemoryMaintenanceQuestionState = typeof MEMORY_MAINTENANCE_QUESTION_STATES[number]

export const MEMORY_DISCOVERY_DECISIONS = ['pending', 'independent', 'ordinary', 'uncertain', 'registered', 'dismissed'] as const
export type MemoryDiscoveryDecision = typeof MEMORY_DISCOVERY_DECISIONS[number]

export const MEMORY_DISCOVERY_SIGNAL_KINDS = ['file_read', 'file_write', 'file_edit', 'workdir', 'message', 'manual'] as const
export type MemoryDiscoverySignalKind = typeof MEMORY_DISCOVERY_SIGNAL_KINDS[number]

export type MemoryMaintenanceJson = null | boolean | number | string | readonly MemoryMaintenanceJson[] | { readonly [key: string]: MemoryMaintenanceJson }

export class MemoryMaintenanceStoreError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryMaintenanceStoreError' }
}
export class MemoryMaintenanceNotFoundError extends MemoryMaintenanceStoreError {
  constructor(message: string) { super(message); this.name = 'MemoryMaintenanceNotFoundError' }
}
export class MemoryMaintenanceConflictError extends MemoryMaintenanceStoreError {
  constructor(message: string) { super(message); this.name = 'MemoryMaintenanceConflictError' }
}
export class MemoryMaintenanceStateError extends MemoryMaintenanceStoreError {
  constructor(message: string) { super(message); this.name = 'MemoryMaintenanceStateError' }
}

export interface MemoryMaintenanceTask {
  readonly id: string
  readonly kind: string
  readonly projectKey: string
  readonly dedupeKey: string
  readonly payload: MemoryMaintenanceJson
  readonly state: MemoryMaintenanceTaskStatus
  readonly attempts: number
  readonly maxAttempts: number
  readonly dueAt: number | null
  readonly leaseUntil: number | null
  readonly leaseOwner: string | null
  readonly priority: number
  readonly retryable: boolean
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastError: string | null
  readonly result: MemoryMaintenanceJson | null
  readonly revision: number
}

export interface MemoryMaintenanceTaskInput {
  readonly id?: string
  readonly kind: string
  readonly projectKey: string
  readonly dedupeKey: string
  readonly payload?: MemoryMaintenanceJson
  readonly maxAttempts?: number
  readonly dueAt?: number
  readonly priority?: number
}

export interface MemoryMaintenanceEnqueueResult {
  readonly task: MemoryMaintenanceTask
  readonly created: boolean
}

export interface MemoryMaintenanceClaimOptions {
  readonly leaseOwner: string
  readonly leaseMs?: number
}

export interface MemoryMaintenanceRetryOptions {
  readonly retryable?: boolean
  readonly delayMs?: number
}

export interface MemoryMaintenanceTaskListFilter {
  readonly state?: MemoryMaintenanceTaskStatus | readonly MemoryMaintenanceTaskStatus[]
  readonly projectKey?: string
  readonly kind?: string
  readonly dedupeKey?: string
  readonly limit?: number
}

export interface MemoryMaintenanceQuestionInput {
  readonly id?: string
  readonly prompt: string
  readonly detail?: string
  readonly options?: MemoryMaintenanceJson
}

export interface MemoryMaintenanceQuestion {
  readonly id: string
  readonly taskId: string
  readonly projectKey: string
  readonly prompt: string
  readonly detail: string | null
  readonly options: MemoryMaintenanceJson
  readonly state: MemoryMaintenanceQuestionState
  readonly answer: MemoryMaintenanceJson | null
  readonly createdAt: number
  readonly updatedAt: number
  readonly answeredAt: number | null
  readonly revision: number
}

export interface MemoryMaintenanceWaitResult {
  readonly task: MemoryMaintenanceTask
  readonly question: MemoryMaintenanceQuestion
}

export interface MemoryMaintenanceAnswerResult {
  readonly task: MemoryMaintenanceTask
  readonly question: MemoryMaintenanceQuestion
}

export interface MemoryMaintenanceQuestionListFilter {
  readonly taskId?: string
  readonly after?: Pick<MemoryMaintenanceQuestion, 'createdAt' | 'id'>
  readonly projectKey?: string
  readonly state?: MemoryMaintenanceQuestionState | readonly MemoryMaintenanceQuestionState[]
  readonly limit?: number
}

export interface MemoryDiscoveryCandidateInput {
  readonly id?: string
  readonly projectKey: string
  readonly name: string
  readonly directoryIdentity?: string
  readonly fingerprint: string
  readonly evidence?: MemoryMaintenanceJson
}

export interface MemoryDiscoveryCandidate {
  readonly id: string
  readonly projectKey: string
  readonly name: string
  readonly directoryIdentity: string
  readonly fingerprint: string
  readonly evidence: MemoryMaintenanceJson
  readonly decision: MemoryDiscoveryDecision
  readonly createdAt: number
  readonly updatedAt: number
  readonly evaluatedAt: number | null
  readonly revision: number
}

export interface MemoryDiscoveryCandidateUpsertResult {
  readonly candidate: MemoryDiscoveryCandidate
  readonly created: boolean
  readonly changed: boolean
}

export interface MemoryDiscoveryCandidateListFilter {
  readonly projectKey?: string
  readonly decision?: MemoryDiscoveryDecision | readonly MemoryDiscoveryDecision[]
  readonly limit?: number
}

export interface MemoryDiscoverySignalInput {
  readonly id?: string
  readonly projectKey: string
  readonly candidateName: string
  readonly kind: MemoryDiscoverySignalKind
  readonly path?: string
  readonly count?: number
}

export interface MemoryDiscoverySignal {
  readonly id: string
  readonly projectKey: string
  readonly candidateName: string
  readonly kind: MemoryDiscoverySignalKind
  readonly path: string
  readonly count: number
  readonly firstSeenAt: number
  readonly lastSeenAt: number
  readonly consumedAt: number | null
  readonly revision: number
}

export interface MemoryDiscoverySignalListFilter {
  readonly projectKey?: string
  readonly candidateName?: string
  readonly kind?: MemoryDiscoverySignalKind
  readonly unconsumedOnly?: boolean
  readonly limit?: number
}

export interface MemoryMaintenanceStoreOptions {
  readonly filePath?: string
  readonly home?: string | (() => string)
  readonly now?: () => number
}

interface MemoryMaintenanceTaskRow extends Record<string, unknown> {
  id: string; kind: string; project_key: string; dedupe_key: string; payload: string
  state: string; attempts: number; max_attempts: number; due_at: number | null; lease_until: number | null
  lease_owner: string | null; priority: number; retryable: number; created_at: number; updated_at: number
  last_error: string | null; result: string | null; revision: number
}

interface MemoryMaintenanceQuestionRow extends Record<string, unknown> {
  id: string; task_id: string; project_key: string; prompt: string; detail: string | null; options: string
  state: string; answer: string | null; created_at: number; updated_at: number; answered_at: number | null; revision: number
}

interface MemoryDiscoveryCandidateRow extends Record<string, unknown> {
  id: string; project_key: string; name: string; directory_identity: string; fingerprint: string; evidence: string
  decision: string; created_at: number; updated_at: number; evaluated_at: number | null; revision: number
}

interface MemoryDiscoverySignalRow extends Record<string, unknown> {
  id: string; project_key: string; candidate_name: string; kind: string; path: string; count: number
  first_seen_at: number; last_seen_at: number; consumed_at: number | null; revision: number
}

function parseJsonText(text: string, label: string): MemoryMaintenanceJson {
  try { return JSON.parse(text) as MemoryMaintenanceJson } catch { throw new MemoryMaintenanceStoreError(label + '的 JSON 已损坏。') }
}

function jsonText(value: unknown, label: string): string {
  let text: string | undefined
  try { text = JSON.stringify(value) } catch { throw new MemoryMaintenanceStoreError(label + ' 无法序列化为 JSON。') }
  if (text === undefined) throw new MemoryMaintenanceStoreError(label + ' 必须是可序列化的 JSON 值。')
  return text
}

function sameJson(left: MemoryMaintenanceJson, right: MemoryMaintenanceJson): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => sameJson(value, right[index]!))
  }
  if (typeof left === 'object' && left !== null && typeof right === 'object' && right !== null) {
    const leftRecord = left as { readonly [key: string]: MemoryMaintenanceJson }
    const rightRecord = right as { readonly [key: string]: MemoryMaintenanceJson }
    const leftKeys = Object.keys(leftRecord)
    const rightKeys = Object.keys(rightRecord)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every(key => Object.prototype.hasOwnProperty.call(rightRecord, key) && sameJson(leftRecord[key]!, rightRecord[key]!))
  }
  return false
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new MemoryMaintenanceStoreError('记忆维护任务的 ' + field + ' 不能为空。')
  return value.trim()
}

function requireInteger(value: unknown, field: string, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new MemoryMaintenanceStoreError('记忆维护任务的 ' + field + ' 必须是至少 ' + minimum + ' 的整数。')
  return value
}

function taskOf(row: MemoryMaintenanceTaskRow): MemoryMaintenanceTask {
  return {
    id: row.id, kind: row.kind, projectKey: row.project_key, dedupeKey: row.dedupe_key,
    payload: parseJsonText(row.payload, '任务 payload'), state: row.state as MemoryMaintenanceTaskStatus,
    attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts), dueAt: row.due_at === null ? null : Number(row.due_at),
    leaseUntil: row.lease_until === null ? null : Number(row.lease_until), leaseOwner: row.lease_owner,
    priority: Number(row.priority), retryable: Number(row.retryable) === 1, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
    lastError: row.last_error, result: row.result === null ? null : parseJsonText(row.result, '任务 result'), revision: Number(row.revision),
  }
}

function questionOf(row: MemoryMaintenanceQuestionRow): MemoryMaintenanceQuestion {
  return {
    id: row.id, taskId: row.task_id, projectKey: row.project_key, prompt: row.prompt, detail: row.detail,
    options: parseJsonText(row.options, '问题的 options'), state: row.state as MemoryMaintenanceQuestionState,
    answer: row.answer === null ? null : parseJsonText(row.answer, '问题的 answer'), createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at), answeredAt: row.answered_at === null ? null : Number(row.answered_at), revision: Number(row.revision),
  }
}

function candidateOf(row: MemoryDiscoveryCandidateRow): MemoryDiscoveryCandidate {
  return {
    id: row.id, projectKey: row.project_key, name: row.name, directoryIdentity: row.directory_identity,
    fingerprint: row.fingerprint, evidence: parseJsonText(row.evidence, '发现候选 evidence'), decision: row.decision as MemoryDiscoveryDecision,
    createdAt: Number(row.created_at), updatedAt: Number(row.updated_at), evaluatedAt: row.evaluated_at === null ? null : Number(row.evaluated_at), revision: Number(row.revision),
  }
}

function signalOf(row: MemoryDiscoverySignalRow): MemoryDiscoverySignal {
  return {
    id: row.id, projectKey: row.project_key, candidateName: row.candidate_name, kind: row.kind as MemoryDiscoverySignalKind,
    path: row.path, count: Number(row.count), firstSeenAt: Number(row.first_seen_at), lastSeenAt: Number(row.last_seen_at),
    consumedAt: row.consumed_at === null ? null : Number(row.consumed_at), revision: Number(row.revision),
  }
}

export function memoryMaintenanceDatabasePath(home: string = dshHomeDir()): string {
  return path.join(memoryStorageDir(home), 'memory-maintenance.sqlite')
}

export function memoryMaintenanceRetryDelayMs(attempts: number, baseMs: number = MEMORY_MAINTENANCE_RETRY_BASE_MS): number {
  const normalized = Math.max(1, Math.trunc(attempts))
  return Math.min(MEMORY_MAINTENANCE_RETRY_MAX_MS, baseMs * 2 ** (normalized - 1))
}

/** 一个 DSH home 共用的持久维护任务、用户问题、发现候选与信号存储；不随项目备份复制 */
export class MemoryMaintenanceStore {
  readonly filePath: string
  private readonly db: DatabaseSync
  private readonly now: () => number
  private closed = false

  constructor(options: MemoryMaintenanceStoreOptions = {}) {
    const home = typeof options.home === 'function' ? options.home() : options.home ?? dshHomeDir()
    this.filePath = path.resolve(options.filePath ?? memoryMaintenanceDatabasePath(home))
    this.now = options.now ?? Date.now
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.filePath)
    this.db = db
    try {
      db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL')
      try { chmodSync(this.filePath, 0o600) } catch { /* Windows ACL 和非 POSIX 文件系统不使用 mode 位 */ }
      this.migrate()
    } catch (error) {
      try { db.close() } catch { /* 数据库可能在打开失败时已经关闭 */ }
      throw error
    }
  }

  migrate(): number {
    const row = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    const current = Number(row.user_version)
    if (current > MEMORY_MAINTENANCE_SCHEMA_VERSION) throw new MemoryMaintenanceStoreError('记忆维护数据库版本 ' + current + ' 高于当前支持版本 ' + MEMORY_MAINTENANCE_SCHEMA_VERSION + '。')
    if (current === MEMORY_MAINTENANCE_SCHEMA_VERSION) return current
    this.transaction(() => {
      this.db.exec([
        "CREATE TABLE IF NOT EXISTS memory_maintenance_tasks (",
        "  id TEXT PRIMARY KEY, kind TEXT NOT NULL, project_key TEXT NOT NULL, dedupe_key TEXT NOT NULL,",
        "  payload TEXT NOT NULL DEFAULT 'null', state TEXT NOT NULL DEFAULT 'pending'",
        "    CHECK (state IN ('pending','running','waiting_user','completed','failed','cancelled')),",
        "  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), max_attempts INTEGER NOT NULL DEFAULT 4 CHECK (max_attempts >= 1),",
        "  due_at INTEGER, lease_until INTEGER, lease_owner TEXT, priority INTEGER NOT NULL DEFAULT 0,",
        "  retryable INTEGER NOT NULL DEFAULT 1 CHECK (retryable IN (0,1)), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,",
        "  last_error TEXT, result TEXT, revision INTEGER NOT NULL DEFAULT 1);",
        "CREATE UNIQUE INDEX IF NOT EXISTS memory_maintenance_tasks_active_dedupe ON memory_maintenance_tasks(dedupe_key)",
        "  WHERE (state IN ('pending','running','waiting_user') OR (state = 'failed' AND retryable = 1 AND attempts < max_attempts));",
        "CREATE INDEX IF NOT EXISTS memory_maintenance_tasks_claim ON memory_maintenance_tasks(state, due_at, priority DESC, created_at ASC, id ASC);",
        "CREATE TABLE IF NOT EXISTS memory_maintenance_questions (",
        "  id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES memory_maintenance_tasks(id) ON DELETE CASCADE, project_key TEXT NOT NULL,",
        "  prompt TEXT NOT NULL, detail TEXT, options TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'open'",
        "    CHECK (state IN ('open','answered','cancelled')), answer TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,",
        "  answered_at INTEGER, revision INTEGER NOT NULL DEFAULT 1);",
        "CREATE UNIQUE INDEX IF NOT EXISTS memory_maintenance_questions_one_open ON memory_maintenance_questions(task_id) WHERE state = 'open';",
        "CREATE INDEX IF NOT EXISTS memory_maintenance_questions_project ON memory_maintenance_questions(project_key, state, created_at);",
        "CREATE TABLE IF NOT EXISTS memory_discovery_candidates (",
        "  id TEXT PRIMARY KEY, project_key TEXT NOT NULL, name TEXT NOT NULL, directory_identity TEXT NOT NULL DEFAULT '',",
        "  fingerprint TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT 'null', decision TEXT NOT NULL DEFAULT 'pending'",
        "    CHECK (decision IN ('pending','independent','ordinary','uncertain','registered','dismissed')),",
        "  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, evaluated_at INTEGER, revision INTEGER NOT NULL DEFAULT 1,",
        "  UNIQUE(project_key, name));",
        "CREATE INDEX IF NOT EXISTS memory_discovery_candidates_project ON memory_discovery_candidates(project_key, decision);",
        "CREATE TABLE IF NOT EXISTS memory_discovery_signals (",
        "  id TEXT PRIMARY KEY, project_key TEXT NOT NULL, candidate_name TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL DEFAULT '',",
        "  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1), first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,",
        "  consumed_at INTEGER, revision INTEGER NOT NULL DEFAULT 1, UNIQUE(project_key, candidate_name, kind, path));",
        "CREATE INDEX IF NOT EXISTS memory_discovery_signals_candidate ON memory_discovery_signals(project_key, candidate_name, last_seen_at DESC);",
      ].join('\n'))
      this.db.exec('PRAGMA user_version = ' + MEMORY_MAINTENANCE_SCHEMA_VERSION)
    })
    return MEMORY_MAINTENANCE_SCHEMA_VERSION
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try { const result = operation(); this.db.exec('COMMIT'); return result } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  private taskById(id: string): MemoryMaintenanceTask | undefined {
    const row = this.db.prepare('SELECT * FROM memory_maintenance_tasks WHERE id = ?').get(id) as unknown as MemoryMaintenanceTaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  }

  private requireTask(id: string, expectedRevision?: number): MemoryMaintenanceTask {
    const task = this.taskById(id)
    if (task === undefined) throw new MemoryMaintenanceNotFoundError('记忆维护任务 ' + id + ' 不存在。')
    if (expectedRevision !== undefined && task.revision !== expectedRevision) throw new MemoryMaintenanceConflictError('记忆维护任务 ' + id + ' 已变化，请重新读取（当前修订 ' + task.revision + '）。')
    return task
  }

  private questionById(id: string): MemoryMaintenanceQuestion | undefined {
    const row = this.db.prepare('SELECT * FROM memory_maintenance_questions WHERE id = ?').get(id) as unknown as MemoryMaintenanceQuestionRow | undefined
    return row === undefined ? undefined : questionOf(row)
  }

  get(id: string): MemoryMaintenanceTask | undefined { return this.taskById(id) }

  ownsClaim(task: MemoryMaintenanceTask): boolean {
    if (this.closed || task.leaseUntil === null || task.leaseUntil <= this.now()) return false
    const current = this.get(task.id)
    return current?.state === 'running' && current.revision === task.revision
      && current.leaseOwner === task.leaseOwner && current.leaseUntil === task.leaseUntil
  }

  getQuestion(id: string): MemoryMaintenanceQuestion | undefined { return this.questionById(id) }

  findActiveByDedupeKey(dedupeKey: string): MemoryMaintenanceTask | undefined {
    const row = this.db.prepare("SELECT * FROM memory_maintenance_tasks WHERE dedupe_key = ? AND (state IN ('pending','running','waiting_user') OR (state = 'failed' AND retryable = 1 AND attempts < max_attempts)) ORDER BY created_at ASC, id ASC LIMIT 1").get(dedupeKey) as unknown as MemoryMaintenanceTaskRow | undefined
    return row === undefined ? undefined : taskOf(row)
  }

  enqueue(input: MemoryMaintenanceTaskInput): MemoryMaintenanceEnqueueResult {
    const kind = requireText(input.kind, 'kind')
    const projectKey = requireText(input.projectKey, 'projectKey')
    const dedupeKey = requireText(input.dedupeKey, 'dedupeKey')
    const maxAttempts = input.maxAttempts === undefined ? MEMORY_MAINTENANCE_DEFAULT_MAX_ATTEMPTS : requireInteger(input.maxAttempts, 'maxAttempts', 1)
    const priority = input.priority === undefined ? 0 : requireInteger(input.priority, 'priority', Number.MIN_SAFE_INTEGER)
    const now = this.now()
    const dueAt = input.dueAt === undefined ? now : requireInteger(input.dueAt, 'dueAt', 0)
    return this.transaction(() => {
      const active = this.findActiveByDedupeKey(dedupeKey)
      if (active !== undefined) {
        if (active.projectKey !== projectKey) throw new MemoryMaintenanceConflictError('dedupeKey ' + dedupeKey + ' 已被其他项目的活动任务占用。')
        return { task: active, created: false }
      }
      const id = input.id ?? randomUUID()
      this.db.prepare('INSERT INTO memory_maintenance_tasks(id, kind, project_key, dedupe_key, payload, state, attempts, max_attempts, due_at, priority, retryable, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?, ?, 1)')
        .run(id, kind, projectKey, dedupeKey, jsonText(input.payload ?? null, 'payload'), 'pending', maxAttempts, dueAt, priority, now, now)
      const task = this.requireTask(id)
      return { task, created: true }
    })
  }

  claimNext(options: MemoryMaintenanceClaimOptions): MemoryMaintenanceTask | undefined {
    const leaseOwner = requireText(options.leaseOwner, 'leaseOwner')
    const leaseMs = options.leaseMs === undefined ? MEMORY_MAINTENANCE_DEFAULT_LEASE_MS : requireInteger(options.leaseMs, 'leaseMs', 1)
    const now = this.now()
    return this.transaction(() => {
      const row = this.db.prepare("SELECT * FROM memory_maintenance_tasks WHERE (state = 'pending' OR (state = 'failed' AND retryable = 1 AND attempts < max_attempts)) AND due_at IS NOT NULL AND due_at <= ? ORDER BY priority DESC, due_at ASC, created_at ASC, id ASC LIMIT 1").get(now) as unknown as MemoryMaintenanceTaskRow | undefined
      if (row === undefined) return undefined
      const result = this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'running', attempts = attempts + 1, lease_until = ?, lease_owner = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND state = ?").run(now + leaseMs, leaseOwner, now, row.id, Number(row.revision), row.state)
      if (Number(result.changes) !== 1) return undefined
      return this.taskById(row.id)
    })
  }

  complete(id: string, expectedRevision: number, result?: MemoryMaintenanceJson): MemoryMaintenanceTask {
    return this.transaction(() => {
      const task = this.requireTask(id, expectedRevision)
      if (task.state !== 'running') throw new MemoryMaintenanceStateError('记忆维护任务 ' + id + ' 不是运行中，不能完成（当前 ' + task.state + '）。')
      const now = this.now()
      this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'completed', result = ?, last_error = NULL, lease_until = NULL, lease_owner = NULL, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(result === undefined ? null : jsonText(result, 'result'), now, id, expectedRevision)
      return this.requireTask(id)
    })
  }

  retry(id: string, expectedRevision: number, lastError: string, options: MemoryMaintenanceRetryOptions = {}): MemoryMaintenanceTask {
    const errorText = requireText(lastError, 'lastError')
    const delayMs = options.delayMs === undefined ? undefined : requireInteger(options.delayMs, 'delayMs', 0)
    return this.transaction(() => {
      const task = this.requireTask(id, expectedRevision)
      if (task.state !== 'running') throw new MemoryMaintenanceStateError('记忆维护任务 ' + id + ' 不是运行中，不能重试（当前 ' + task.state + '）。')
      const now = this.now()
      const exhausted = options.retryable === false || task.attempts >= task.maxAttempts
      const delay = delayMs ?? memoryMaintenanceRetryDelayMs(task.attempts)
      this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'failed', retryable = ?, due_at = ?, lease_until = NULL, lease_owner = NULL, last_error = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(exhausted ? 0 : 1, exhausted ? null : now + delay, errorText, now, id, expectedRevision)
      return this.requireTask(id)
    })
  }

  waitForUser(id: string, expectedRevision: number, question: MemoryMaintenanceQuestionInput, options: { releaseDedupe?: boolean } = {}): MemoryMaintenanceWaitResult {
    const prompt = requireText(question.prompt, 'prompt')
    return this.transaction(() => {
      const task = this.requireTask(id, expectedRevision)
      if (task.state !== 'running') throw new MemoryMaintenanceStateError('记忆维护任务 ' + id + ' 不是运行中，不能进入等待用户状态（当前 ' + task.state + '）。')
      const now = this.now()
      const questionId = question.id ?? randomUUID()
      // 复核的回答只针对已经保存的建议，不占用下一批记录的项目去重键。
      const dedupeKey = options.releaseDedupe ? 'question:' + questionId : task.dedupeKey
      this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'waiting_user', dedupe_key = ?, lease_until = NULL, lease_owner = NULL, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(dedupeKey, now, id, expectedRevision)
      this.db.prepare('INSERT INTO memory_maintenance_questions(id, task_id, project_key, prompt, detail, options, state, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
        .run(questionId, id, task.projectKey, prompt, question.detail ?? null, jsonText(question.options ?? [], 'question options'), 'open', now, now)
      const savedQuestion = this.questionById(questionId)
      if (savedQuestion === undefined) throw new MemoryMaintenanceStoreError('记忆维护问题 ' + questionId + ' 未保存。')
      return { task: this.requireTask(id), question: savedQuestion }
    })
  }

  answerQuestion(questionId: string, expectedRevision: number, answer: MemoryMaintenanceJson): MemoryMaintenanceAnswerResult {
    return this.transaction(() => {
      const question = this.questionById(questionId)
      if (question === undefined) throw new MemoryMaintenanceNotFoundError('记忆维护问题 ' + questionId + ' 不存在。')
      if (question.state === 'answered' && question.answer !== null && sameJson(question.answer, answer)) {
        return { task: this.requireTask(question.taskId), question }
      }
      if (question.revision !== expectedRevision) throw new MemoryMaintenanceConflictError('记忆维护问题 ' + questionId + ' 已变化，请重新读取（当前修订 ' + question.revision + '）。')
      if (question.state !== 'open') throw new MemoryMaintenanceStateError('记忆维护问题 ' + questionId + ' 不是待回答状态（当前 ' + question.state + '）。')
      const task = this.requireTask(question.taskId)
      if (task.state !== 'waiting_user') throw new MemoryMaintenanceStateError('记忆维护任务 ' + task.id + ' 不在等待用户状态（当前 ' + task.state + '）。')
      const now = this.now()
      this.db.prepare("UPDATE memory_maintenance_questions SET state = 'answered', answer = ?, answered_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(jsonText(answer, 'answer'), now, now, questionId, expectedRevision)
      this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'pending', due_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(now, now, task.id, task.revision)
      return { task: this.requireTask(task.id), question: this.questionById(questionId)! }
    })
  }

  cancel(id: string, expectedRevision: number, reason?: string): MemoryMaintenanceTask {
    return this.transaction(() => {
      const task = this.requireTask(id, expectedRevision)
      if (task.state === 'completed' || task.state === 'cancelled') throw new MemoryMaintenanceStateError('记忆维护任务 ' + id + ' 已是终态，不能取消（当前 ' + task.state + '）。')
      const now = this.now()
      this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'cancelled', last_error = COALESCE(?, last_error), lease_until = NULL, lease_owner = NULL, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(reason === undefined ? null : reason, now, id, expectedRevision)
      this.db.prepare("UPDATE memory_maintenance_questions SET state = 'cancelled', updated_at = ?, revision = revision + 1 WHERE task_id = ? AND state = 'open'").run(now, id)
      return this.requireTask(id)
    })
  }

  recoverExpired(now: number = this.now()): MemoryMaintenanceTask[] {
    return this.transaction(() => {
      const rows = this.db.prepare("SELECT * FROM memory_maintenance_tasks WHERE state = 'running' AND (lease_until IS NULL OR lease_until <= ?) ORDER BY id ASC").all(now) as unknown as MemoryMaintenanceTaskRow[]
      const recovered: MemoryMaintenanceTask[] = []
      for (const row of rows) {
        const attempts = Number(row.attempts)
        const maxAttempts = Number(row.max_attempts)
        const exhausted = attempts >= maxAttempts
        this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'failed', retryable = ?, due_at = ?, lease_until = NULL, lease_owner = NULL, last_error = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
          .run(exhausted ? 0 : 1, exhausted ? null : now + memoryMaintenanceRetryDelayMs(attempts), 'lease_expired', now, row.id, Number(row.revision))
        recovered.push(this.requireTask(row.id))
      }
      return recovered
    })
  }

  /** 停用或卸载时把本工作器持有的租约放回待运行；不消耗新的重试次数。 */
  releaseLeases(leaseOwner: string, reason: string = 'worker_released'): number {
    const owner = requireText(leaseOwner, 'leaseOwner')
    const now = this.now()
    const result = this.db.prepare("UPDATE memory_maintenance_tasks SET state = 'pending', retryable = 1, due_at = ?, lease_until = NULL, lease_owner = NULL, last_error = ?, updated_at = ?, revision = revision + 1 WHERE state = 'running' AND lease_owner = ?")
      .run(now, reason, now, owner)
    return Number(result.changes)
  }

  /** 最近的持久唤醒时间，包含待运行任务、可重试失败任务和遗留 running 租约的到期时间。 */
  nextWakeAt(): number | null {
    const row = this.db.prepare([
      'SELECT MIN(value) AS value FROM (',
      "  SELECT due_at AS value FROM memory_maintenance_tasks WHERE state = 'pending' AND due_at IS NOT NULL",
      '  UNION ALL',
      "  SELECT due_at AS value FROM memory_maintenance_tasks WHERE state = 'failed' AND retryable = 1 AND attempts < max_attempts AND due_at IS NOT NULL",
      '  UNION ALL',
      "  SELECT lease_until AS value FROM memory_maintenance_tasks WHERE state = 'running' AND lease_until IS NOT NULL",
      ')',
    ].join('\n')).get() as { value: number | null }
    return row.value === null ? null : Number(row.value)
  }

  list(filter: MemoryMaintenanceTaskListFilter = {}): MemoryMaintenanceTask[] {
    const where = ['1 = 1']
    const params: (string | number)[] = []
    if (filter.state !== undefined) {
      const states = Array.isArray(filter.state) ? filter.state : [filter.state]
      if (states.length === 0) return []
      where.push('state IN (' + states.map(() => '?').join(',') + ')')
      for (const state of states) params.push(state)
    }
    if (filter.projectKey !== undefined) { where.push('project_key = ?'); params.push(filter.projectKey) }
    if (filter.kind !== undefined) { where.push('kind = ?'); params.push(filter.kind) }
    if (filter.dedupeKey !== undefined) { where.push('dedupe_key = ?'); params.push(filter.dedupeKey) }
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 500))
    params.push(limit)
    const rows = this.db.prepare('SELECT * FROM memory_maintenance_tasks WHERE ' + where.join(' AND ') + ' ORDER BY priority DESC, due_at ASC, created_at ASC, id ASC LIMIT ?').all(...params) as unknown as MemoryMaintenanceTaskRow[]
    return rows.map(taskOf)
  }

  listQuestions(filter: MemoryMaintenanceQuestionListFilter = {}): MemoryMaintenanceQuestion[] {
    const where = ['1 = 1']
    const params: (string | number)[] = []
    if (filter.taskId !== undefined) { where.push('task_id = ?'); params.push(filter.taskId) }
    if (filter.projectKey !== undefined) { where.push('project_key = ?'); params.push(filter.projectKey) }
    if (filter.state !== undefined) {
      const states = Array.isArray(filter.state) ? filter.state : [filter.state]
      if (states.length === 0) return []
      where.push('state IN (' + states.map(() => '?').join(',') + ')')
      for (const state of states) params.push(state)
    }
    if (filter.after) {
      where.push('(created_at, id) > (?, ?)')
      params.push(filter.after.createdAt, filter.after.id)
    }
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 500))
    params.push(limit)
    const rows = this.db.prepare('SELECT * FROM memory_maintenance_questions WHERE ' + where.join(' AND ') + ' ORDER BY created_at ASC, id ASC LIMIT ?').all(...params) as unknown as MemoryMaintenanceQuestionRow[]
    return rows.map(questionOf)
  }

  getDiscoveryCandidate(id: string): MemoryDiscoveryCandidate | undefined {
    const row = this.db.prepare('SELECT * FROM memory_discovery_candidates WHERE id = ?').get(id) as unknown as MemoryDiscoveryCandidateRow | undefined
    return row === undefined ? undefined : candidateOf(row)
  }

  upsertDiscoveryCandidate(input: MemoryDiscoveryCandidateInput): MemoryDiscoveryCandidateUpsertResult {
    const projectKey = requireText(input.projectKey, 'projectKey')
    const name = requireText(input.name, 'name')
    const fingerprint = requireText(input.fingerprint, 'fingerprint')
    const evidenceText = jsonText(input.evidence ?? null, 'evidence')
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM memory_discovery_candidates WHERE project_key = ? AND name = ?').get(projectKey, name) as unknown as MemoryDiscoveryCandidateRow | undefined
      if (row === undefined) {
        const id = input.id ?? randomUUID()
        const now = this.now()
        this.db.prepare('INSERT INTO memory_discovery_candidates(id, project_key, name, directory_identity, fingerprint, evidence, decision, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
          .run(id, projectKey, name, input.directoryIdentity ?? '', fingerprint, evidenceText, 'pending', now, now)
        return { candidate: this.getDiscoveryCandidate(id)!, created: true, changed: true }
      }
      const changed = row.fingerprint !== fingerprint || row.directory_identity !== (input.directoryIdentity ?? '') || row.evidence !== evidenceText
      if (!changed) return { candidate: candidateOf(row), created: false, changed: false }
      const now = this.now()
      this.db.prepare("UPDATE memory_discovery_candidates SET directory_identity = ?, fingerprint = ?, evidence = ?, decision = 'pending', evaluated_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
        .run(input.directoryIdentity ?? '', fingerprint, evidenceText, now, row.id, Number(row.revision))
      return { candidate: this.getDiscoveryCandidate(row.id)!, created: false, changed: true }
    })
  }

  listDiscoveryCandidates(filter: MemoryDiscoveryCandidateListFilter = {}): MemoryDiscoveryCandidate[] {
    const where = ['1 = 1']
    const params: (string | number)[] = []
    if (filter.projectKey !== undefined) { where.push('project_key = ?'); params.push(filter.projectKey) }
    if (filter.decision !== undefined) {
      const decisions = Array.isArray(filter.decision) ? filter.decision : [filter.decision]
      if (decisions.length === 0) return []
      where.push('decision IN (' + decisions.map(() => '?').join(',') + ')')
      for (const decision of decisions) params.push(decision)
    }
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 500))
    params.push(limit)
    const rows = this.db.prepare('SELECT * FROM memory_discovery_candidates WHERE ' + where.join(' AND ') + ' ORDER BY updated_at DESC, name ASC LIMIT ?').all(...params) as unknown as MemoryDiscoveryCandidateRow[]
    return rows.map(candidateOf)
  }

  setDiscoveryCandidateDecision(id: string, expectedRevision: number, decision: MemoryDiscoveryDecision): MemoryDiscoveryCandidate {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM memory_discovery_candidates WHERE id = ?').get(id) as unknown as MemoryDiscoveryCandidateRow | undefined
      if (row === undefined) throw new MemoryMaintenanceNotFoundError('发现候选 ' + id + ' 不存在。')
      if (Number(row.revision) !== expectedRevision) throw new MemoryMaintenanceConflictError('发现候选 ' + id + ' 已变化，请重新读取（当前修订 ' + row.revision + '）。')
      const now = this.now()
      this.db.prepare('UPDATE memory_discovery_candidates SET decision = ?, evaluated_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(decision, now, now, id, expectedRevision)
      return this.getDiscoveryCandidate(id)!
    })
  }

  recordDiscoverySignal(input: MemoryDiscoverySignalInput): MemoryDiscoverySignal {
    const projectKey = requireText(input.projectKey, 'projectKey')
    const candidateName = requireText(input.candidateName, 'candidateName')
    if (!MEMORY_DISCOVERY_SIGNAL_KINDS.includes(input.kind)) throw new MemoryMaintenanceStoreError('发现信号 kind 无效：' + String(input.kind) + '。')
    const signalPath = input.path ?? ''
    const amount = input.count === undefined ? 1 : requireInteger(input.count, 'count', 1)
    const now = this.now()
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM memory_discovery_signals WHERE project_key = ? AND candidate_name = ? AND kind = ? AND path = ?').get(projectKey, candidateName, input.kind, signalPath) as unknown as MemoryDiscoverySignalRow | undefined
      if (row !== undefined) {
        this.db.prepare('UPDATE memory_discovery_signals SET count = CASE WHEN consumed_at IS NULL THEN count + ? ELSE ? END, last_seen_at = ?, consumed_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
          .run(amount, amount, now, now, row.id, Number(row.revision))
        return signalOf(this.db.prepare('SELECT * FROM memory_discovery_signals WHERE id = ?').get(row.id) as unknown as MemoryDiscoverySignalRow)
      }
      const id = input.id ?? randomUUID()
      this.db.prepare('INSERT INTO memory_discovery_signals(id, project_key, candidate_name, kind, path, count, first_seen_at, last_seen_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
        .run(id, projectKey, candidateName, input.kind, signalPath, amount, now, now, now)
      return signalOf(this.db.prepare('SELECT * FROM memory_discovery_signals WHERE id = ?').get(id) as unknown as MemoryDiscoverySignalRow)
    })
  }

  listDiscoverySignals(filter: MemoryDiscoverySignalListFilter = {}): MemoryDiscoverySignal[] {
    const where = ['1 = 1']
    const params: (string | number)[] = []
    if (filter.projectKey !== undefined) { where.push('project_key = ?'); params.push(filter.projectKey) }
    if (filter.candidateName !== undefined) { where.push('candidate_name = ?'); params.push(filter.candidateName) }
    if (filter.kind !== undefined) { where.push('kind = ?'); params.push(filter.kind) }
    if (filter.unconsumedOnly === true) where.push('consumed_at IS NULL')
    const limit = Math.max(1, Math.min(filter.limit ?? 100, 500))
    params.push(limit)
    const rows = this.db.prepare('SELECT * FROM memory_discovery_signals WHERE ' + where.join(' AND ') + ' ORDER BY last_seen_at DESC, id ASC LIMIT ?').all(...params) as unknown as MemoryDiscoverySignalRow[]
    return rows.map(signalOf)
  }

  consumeDiscoverySignals(projectKey: string, candidateName?: string): number {
    const where = ['project_key = ?', 'consumed_at IS NULL']
    const params: (string | number)[] = [projectKey]
    if (candidateName !== undefined) { where.push('candidate_name = ?'); params.push(candidateName) }
    const now = this.now()
    const result = this.db.prepare('UPDATE memory_discovery_signals SET consumed_at = ?, updated_at = ?, revision = revision + 1 WHERE ' + where.join(' AND ')).run(now, now, ...params)
    return Number(result.changes)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
