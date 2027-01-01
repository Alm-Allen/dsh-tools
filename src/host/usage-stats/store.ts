import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { dshHomeDir } from '../home.ts'
import type { UsageBucket, UsageRange, UsageStatsDto } from '../../shared/usage-stats.ts'

const USAGE_STATS_SCHEMA_VERSION = 1

export interface UsageStatsEntry {
  readonly at: number
  readonly provider: string
  readonly model: string
  readonly durationMs: number
  readonly requests: number
  readonly input: number
  readonly hit: number
  readonly output: number
  readonly reported: number
}

export interface UsageStatsStoreOptions {
  readonly filePath?: string
  readonly home?: string
  readonly now?: () => number
}

interface UsageStatsAggregateRow {
  readonly bucket: number | string
  readonly provider: string
  readonly model: string
  readonly requests: number
  readonly durationMs: number
  readonly input: number
  readonly hit: number
  readonly output: number
  readonly reported: number
}

export function usageStatsStorageDir(home: string = dshHomeDir()): string {
  return path.join(home, 'storages', 'dsh-tools-usage-stats')
}

export function usageStatsDatabasePath(home: string = dshHomeDir()): string {
  return path.join(usageStatsStorageDir(home), 'usage-stats.sqlite')
}

function localDayKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localDayLabels(now: number, dayCount: number): string[] {
  const current = new Date(now)
  const labels: string[] = []
  for (let offset = dayCount - 1; offset >= 0; offset -= 1) {
    const day = new Date(current.getFullYear(), current.getMonth(), current.getDate() - offset)
    labels.push(localDayKey(day))
  }
  return labels
}

function countOf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0
  return Math.min(Math.trunc(value), Number.MAX_SAFE_INTEGER)
}

export class UsageStatsStore {
  readonly filePath: string
  private readonly now: () => number
  private db: DatabaseSync | undefined
  private closed = false

  constructor(options: UsageStatsStoreOptions = {}) {
    const home = options.home ?? dshHomeDir()
    this.filePath = path.resolve(options.filePath ?? usageStatsDatabasePath(home))
    this.now = options.now ?? Date.now
  }

  private openDatabase(): DatabaseSync {
    if (this.closed) throw new Error('用量统计数据库已关闭。')
    if (this.db !== undefined) return this.db
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.filePath)
    try {
      // 统计与模型调用共用宿主线程，库被占用时避免阻塞其他请求
      db.exec('PRAGMA busy_timeout = 50; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL')
      try { chmodSync(this.filePath, 0o600) } catch { /* Windows ACL 和非 POSIX 文件系统不使用 mode 位 */ }
      this.migrate(db)
      this.db = db
      return db
    } catch (error) {
      try { db.close() } catch { /* 数据库可能已经关闭 */ }
      throw error
    }
  }

  private migrate(db: DatabaseSync): void {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
    const current = Number(row.user_version)
    if (current > USAGE_STATS_SCHEMA_VERSION) throw new Error(`用量统计数据库版本 ${current} 高于当前支持版本 ${USAGE_STATS_SCHEMA_VERSION}。`)
    if (current === USAGE_STATS_SCHEMA_VERSION) return
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec([
        'CREATE TABLE IF NOT EXISTS usage_stats_hourly (',
        '  day TEXT NOT NULL, hour INTEGER NOT NULL CHECK (hour >= 0 AND hour <= 23),',
        '  provider TEXT NOT NULL, model TEXT NOT NULL,',
        '  requests INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),',
        '  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),',
        '  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),',
        '  hit_tokens INTEGER NOT NULL DEFAULT 0 CHECK (hit_tokens >= 0),',
        '  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),',
        '  reported INTEGER NOT NULL DEFAULT 0 CHECK (reported >= 0),',
        '  PRIMARY KEY (day, hour, provider, model)',
        ') WITHOUT ROWID',
      ].join('\n'))
      db.exec('PRAGMA user_version = ' + USAGE_STATS_SCHEMA_VERSION)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { /* 事务可能已经结束 */ }
      throw error
    }
  }

  record(entry: UsageStatsEntry): void {
    const date = new Date(entry.at)
    if (Number.isNaN(date.getTime())) throw new Error('用量统计时间无效。')
    const db = this.openDatabase()
    db.prepare([
      'INSERT INTO usage_stats_hourly(day, hour, provider, model, requests, duration_ms, input_tokens, hit_tokens, output_tokens, reported)',
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'ON CONFLICT(day, hour, provider, model) DO UPDATE SET',
      '  requests = requests + excluded.requests,',
      '  duration_ms = duration_ms + excluded.duration_ms,',
      '  input_tokens = input_tokens + excluded.input_tokens,',
      '  hit_tokens = hit_tokens + excluded.hit_tokens,',
      '  output_tokens = output_tokens + excluded.output_tokens,',
      '  reported = reported + excluded.reported',
    ].join('\n')).run(
      localDayKey(date), date.getHours(), entry.provider, entry.model, countOf(entry.requests), countOf(entry.durationMs),
      countOf(entry.input), countOf(entry.hit), countOf(entry.output), countOf(entry.reported),
    )
  }

  query(range: UsageRange, now: number = this.now()): UsageStatsDto {
    if (this.closed) throw new Error('用量统计数据库已关闭。')
    if (range !== '24h' && range !== '7d' && range !== '30d') throw new Error(`不支持的用量统计范围：${String(range)}`)
    const labels = range === '24h'
      ? Array.from({ length: 24 }, (_, index) => String(index).padStart(2, '0') + ':00')
      : localDayLabels(now, range === '7d' ? 7 : 30)
    const db = this.db ?? (existsSync(this.filePath) ? this.openDatabase() : undefined)
    if (db === undefined) return { labels, buckets: [] }

    if (range === '24h') {
      const day = localDayKey(new Date(now))
      const rows = db.prepare([
        'SELECT hour AS bucket, provider, model, requests, duration_ms AS durationMs,',
        '  input_tokens AS input, hit_tokens AS hit, output_tokens AS output, reported',
        'FROM usage_stats_hourly WHERE day = ? ORDER BY hour ASC, provider ASC, model ASC',
      ].join('\n')).all(day) as unknown as UsageStatsAggregateRow[]
      return { labels, buckets: rows.map(row => this.bucketOf(Number(row.bucket), row)) }
    }

    const bucketIndex = new Map(labels.map((label, index) => [label, index]))
    const rows = db.prepare([
      'SELECT day AS bucket, provider, model, SUM(requests) AS requests, SUM(duration_ms) AS durationMs,',
      '  SUM(input_tokens) AS input, SUM(hit_tokens) AS hit, SUM(output_tokens) AS output, SUM(reported) AS reported',
      'FROM usage_stats_hourly WHERE day BETWEEN ? AND ? GROUP BY day, provider, model',
      'ORDER BY day ASC, provider ASC, model ASC',
    ].join('\n')).all(labels[0], labels[labels.length - 1]) as unknown as UsageStatsAggregateRow[]
    const buckets: UsageBucket[] = []
    for (const row of rows) {
      const index = bucketIndex.get(String(row.bucket))
      if (index === undefined) continue
      buckets.push(this.bucketOf(index, row))
    }
    return { labels, buckets }
  }

  private bucketOf(index: number, row: UsageStatsAggregateRow): UsageBucket {
    return {
      index,
      provider: String(row.provider),
      model: String(row.model),
      requests: Number(row.requests),
      durationMs: Number(row.durationMs),
      input: Number(row.input),
      hit: Number(row.hit),
      output: Number(row.output),
      reported: Number(row.reported),
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.db === undefined) return
    const db = this.db
    this.db = undefined
    db.close()
  }
}
