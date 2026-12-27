import fs from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryProjectRootError, memoryDatabasePath, normalizeProjectRoot } from '../src/host/memory/project-root.ts'
import { MEMORY_EMBEDDING_MODEL, MEMORY_KINDS, MEMORY_SCHEMA_VERSION, SqliteMemoryStore } from '../src/host/memory/store.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
afterEach(async () => { await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))) })

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-memory-${label}-`))
  tempDirs.push(dir)
  return dir
}

describe('project memory identity', () => {
  it('normalizes separator and Windows case into one stable key', async () => {
    const dir = await tempDir('identity')
    const first = await normalizeProjectRoot(dir)
    const second = await normalizeProjectRoot(`${dir}${path.sep}${path.sep}`)
    expect(first.projectKey).toHaveLength(64)
    expect(second.projectKey).toBe(first.projectKey)
    if (process.platform === 'win32') expect((await normalizeProjectRoot(dir.toUpperCase())).projectKey).toBe(first.projectKey)
  })

  it('rejects a missing root and uses DSH_HOME paths', async () => {
    await expect(normalizeProjectRoot(path.join(os.tmpdir(), 'dsh-tools-memory-not-exist-xyz'))).rejects.toBeInstanceOf(MemoryProjectRootError)
    const key = 'a'.repeat(64)
    expect(memoryDatabasePath(key, 'C:\\dsh-home')).toBe(path.join('C:\\dsh-home', 'storages', 'dsh-tools-memory', `${key}.sqlite`))
  })
})

describe('project memory store', () => {
  it('stores, searches full text and vector results, updates and soft-deletes', async () => {
    const root = await tempDir('store')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'project.sqlite')
    const store = new SqliteMemoryStore({ filePath: file, projectKey, now: () => 1000 })
    const first = store.write({ kind: 'decision', title: 'Database migration policy', summary: 'SQLite migrations are versioned', content: 'The project memory database uses a schema version and transactional migrations.', tags: ['sqlite', 'schema'] })
    const second = store.write({ kind: 'fact', title: 'Build command', content: 'Run npm run build before release.', tags: ['build'] })
    expect(store.get(first.id)).toMatchObject({ kind: 'decision', title: 'Database migration policy', tags: ['sqlite', 'schema'] })
    expect(store.list({ kind: 'fact' }).map(record => record.id)).toEqual([second.id])
    expect(store.searchFullText('migrations').map(hit => hit.record.id)).toContain(first.id)
    expect(store.searchVector('transactional database schema').map(hit => hit.record.id)[0]).toBe(first.id)
    const updated = store.update(second.id, { content: 'Run npm run typecheck after editing.', tags: ['build', 'check'] })
    expect(updated.content).toContain('typecheck')
    expect(store.searchFullText('release')).toHaveLength(0)
    expect(store.searchFullText('typecheck')[0]?.record.id).toBe(second.id)
    expect(store.previousRevision(second.id, 1)?.content).toContain('release')
    expect(store.delete(second.id)).toBe(true)
    expect(store.get(second.id)).toBeUndefined()
    expect(store.searchFullText('typecheck')).toEqual([])
    expect(store.list()).toHaveLength(1)
    store.close()
    const reopened = new SqliteMemoryStore({ filePath: file, projectKey, now: () => 2000 })
    expect(reopened.get(first.id)?.title).toBe('Database migration policy')
    expect(reopened.migrate()).toBe(MEMORY_SCHEMA_VERSION)
    reopened.close()
  })

  it('matches Chinese substrings and partial tags in full-text search', async () => {
    const root = await tempDir('chinese-search')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey })
    const record = store.write({ kind: 'fact', title: '项目记忆 projectKey 由规范路径派生', content: '项目记忆用规范路径派生 projectKey。', tags: ['测试隔离'] })
    expect(store.searchFullText('规范路径').map(hit => hit.record.id)).toContain(record.id)
    expect(store.searchFullText('路径').map(hit => hit.record.id)).toContain(record.id)
    expect(store.searchFullText('隔离').map(hit => hit.record.id)).toContain(record.id)
    expect(store.searchFullText('毫不相关')).toEqual([])
    store.close()
  })

  it('stores work history as the work-history kind in memories and never creates a work_histories table', async () => {
    const root = await tempDir('work-history')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'm.sqlite')
    const store = new SqliteMemoryStore({ filePath: file, projectKey, now: () => 300 })
    const record = store.write({ kind: 'note', title: '已排查登录失败', content: '已排查登录失败。根因是会话 cookie 过期，已改为刷新 token。Safari 尚未验证。', tags: [WORK_HISTORY_TAG], sourceSessionId: 's1' })
    expect(record).toMatchObject({ kind: 'work-history', content: '已排查登录失败。根因是会话 cookie 过期，已改为刷新 token。Safari 尚未验证。', sourceSessionId: 's1', tags: [WORK_HISTORY_TAG] })
    expect(store.list().map(item => item.id)).toEqual([record.id])
    expect(store.list({ tag: WORK_HISTORY_TAG }).map(item => item.id)).toEqual([record.id])
    expect(store.count()).toBe(1)
    expect(store.searchFullText('登录失败').map(hit => hit.record.id)).toContain(record.id)
    expect(MEMORY_KINDS).toContain('work-history')
    expect(store.list({ kind: 'work-history' }).map(item => item.id)).toEqual([record.id])
    store.close()
    const reopened = new DatabaseSync(file)
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'work_histories'").get()).toBeUndefined()
    reopened.close()
  })

  it('drops the obsolete work_histories table when upgrading a v3 database', async () => {
    const root = await tempDir('work-history-migration')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'm.sqlite')
    const store = new SqliteMemoryStore({ filePath: file, projectKey })
    store.write({ kind: 'note', title: 'kept', content: 'stays in memories' })
    store.close()
    const legacy = new DatabaseSync(file)
    legacy.exec('CREATE TABLE work_histories (id TEXT PRIMARY KEY, project_key TEXT NOT NULL, content TEXT NOT NULL, source_session_id TEXT, turn INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); PRAGMA user_version = 3')
    legacy.close()
    const reopened = new SqliteMemoryStore({ filePath: file, projectKey })
    expect(reopened.list().map(item => item.title)).toEqual(['kept'])
    reopened.close()
    const check = new DatabaseSync(file)
    expect(check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'work_histories'").get()).toBeUndefined()
    expect(Number((check.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(MEMORY_SCHEMA_VERSION)
    check.close()
  })

  it('migrates legacy tagged notes to work-history kind, refreshes vectors, and queues one full review', async () => {
    const root = await tempDir('work-history-kind-migration')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'm.sqlite')
    const store = new SqliteMemoryStore({ filePath: file, projectKey })
    const record = store.write({ kind: 'note', title: '旧工作历史', content: '旧格式工作历史内容', tags: [WORK_HISTORY_TAG] })
    const plain = store.write({ kind: 'note', title: '普通笔记', content: '普通笔记内容' })
    store.close()
    const legacy = new DatabaseSync(file)
    legacy.prepare("UPDATE memories SET kind = 'note' WHERE id = ?").run(record.id)
    legacy.exec('PRAGMA user_version = 6')
    legacy.close()
    const reopened = new SqliteMemoryStore({ filePath: file, projectKey })
    expect(reopened.get(record.id)?.kind).toBe('work-history')
    expect(reopened.list({ kind: 'work-history' }).map(item => item.id)).toEqual([record.id])
    expect(reopened.list({ kind: 'note' }).map(item => item.id)).toEqual([plain.id])
    expect(reopened.searchVector('旧格式工作历史内容').some(hit => hit.record.id === record.id)).toBe(true)
    expect(reopened.hasPendingUpgradeMaintenance()).toBe(true)
    reopened.prepareMaintenanceReviewQueue()
    expect(reopened.listMaintenanceReviewQueue(10).map(item => item.recordId)).toContain(plain.id)
    expect(reopened.listMaintenanceReviewQueue(10).map(item => item.recordId)).not.toContain(record.id)
    reopened.clearPendingUpgradeMaintenance()
    expect(reopened.hasPendingUpgradeMaintenance()).toBe(false)
    reopened.close()
  })

  it('keeps same-named records from two projects isolated', async () => {
    const rootA = await tempDir('a')
    const rootB = await tempDir('b')
    const a = await normalizeProjectRoot(rootA)
    const b = await normalizeProjectRoot(rootB)
    const dir = await tempDir('databases')
    const storeA = new SqliteMemoryStore({ filePath: path.join(dir, `${a.projectKey}.sqlite`), projectKey: a.projectKey })
    const storeB = new SqliteMemoryStore({ filePath: path.join(dir, `${b.projectKey}.sqlite`), projectKey: b.projectKey })
    storeA.write({ kind: 'fact', title: 'Shared title', content: 'Only project A has this secret.' })
    expect(storeB.list()).toEqual([])
    expect(storeB.searchFullText('secret')).toEqual([])
    storeB.write({ kind: 'fact', title: 'Shared title', content: 'Only project B.' })
    expect(storeA.searchFullText('secret')).toHaveLength(1)
    expect(storeB.searchFullText('secret')).toHaveLength(0)
    storeA.close(); storeB.close()
  })

  it('exports a backup and clear leaves the database usable', async () => {
    const root = await tempDir('export')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey })
    store.write({ kind: 'note', title: 'Note', content: 'Keep this exportable.' })
    expect(store.exportData().records).toHaveLength(1)
    expect(store.clear()).toBe(1)
    expect(store.list()).toEqual([])
    store.close()
  })
})

describe('sqlite-vec vector storage', () => {
  const basis = (index: number): Float32Array => { const vector = new Float32Array(8); vector[index] = 1; return vector }

  it('uses sqlite-vec cosine distance for vector scores', async () => {
    const root = await tempDir('vec-score')
    const { projectKey } = await normalizeProjectRoot(root)
    const embed = (value: string): Float32Array => {
      const lower = value.toLowerCase()
      if (lower.includes('east')) return Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])
      if (lower.includes('north')) return Float32Array.from([0, 1, 0, 0, 0, 0, 0, 0])
      if (lower.includes('west')) return Float32Array.from([-1, 0, 0, 0, 0, 0, 0, 0])
      return new Float32Array(8)
    }
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed })
    const east = store.write({ kind: 'note', title: 'east', content: 'east item' })
    const north = store.write({ kind: 'note', title: 'north', content: 'north item' })
    const west = store.write({ kind: 'note', title: 'west', content: 'west item' })
    const hits = store.searchVector('east', { limit: 3 })
    expect(hits.map(hit => hit.record.id)).toEqual([east.id, north.id, west.id])
    expect(hits[0]!.score).toBeCloseTo(1)
    expect(hits[1]!.score).toBeCloseTo(0)
    expect(hits[2]!.score).toBeCloseTo(-1)
    store.close()
  })

  it('applies kind and tag filters before taking the top K', async () => {
    const root = await tempDir('vec-filter')
    const { projectKey } = await normalizeProjectRoot(root)
    const embed = (value: string): Float32Array => {
      if (value.includes('query')) return Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])
      if (value.includes('closest noise')) return Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])
      if (value.includes('kind target')) return Float32Array.from([0.8, 0.2, 0, 0, 0, 0, 0, 0])
      if (value.includes('tag target')) return Float32Array.from([0.7, 0.3, 0, 0, 0, 0, 0, 0])
      return Float32Array.from([0.6, 0.4, 0, 0, 0, 0, 0, 0])
    }
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed })
    const noise = store.write({ kind: 'note', title: 'closest noise', content: 'x', tags: ['noise'] })
    const kindTarget = store.write({ kind: 'fact', title: 'kind target', content: 'x', tags: ['noise'] })
    const tagTarget = store.write({ kind: 'note', title: 'tag target', content: 'x', tags: ['wanted'] })
    const bothTarget = store.write({ kind: 'fact', title: 'both target', content: 'x', tags: ['wanted'] })
    expect(store.searchVector('query', { limit: 1 })[0]!.record.id).toBe(noise.id)
    expect(store.searchVector('query', { kind: 'fact', limit: 1 })[0]!.record.id).toBe(kindTarget.id)
    expect(store.searchVector('query', { tag: 'wanted', limit: 1 })[0]!.record.id).toBe(tagTarget.id)
    expect(store.searchVector('query', { kind: 'fact', tag: 'wanted', limit: 1 })[0]!.record.id).toBe(bothTarget.id)
    store.close()
  })

  it('returns the true top K beyond the old 1000 candidate window', async () => {
    const root = await tempDir('vec-1001')
    const { projectKey } = await normalizeProjectRoot(root)
    let clock = 0
    const embed = (value: string): Float32Array => value.includes('needle') ? basis(0) : basis(1)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed, now: () => clock++ })
    const needle = store.write({ kind: 'note', title: 'needle first', content: 'oldest' })
    for (let index = 0; index < 1000; index++) store.write({ kind: 'note', title: `filler ${index}`, content: 'filler' })
    expect(store.searchVector('needle', { limit: 1 })[0]!.record.id).toBe(needle.id)
    store.close()
  })

  it('reindexes all records instead of stopping at 500', async () => {
    const root = await tempDir('vec-reindex')
    const { projectKey } = await normalizeProjectRoot(root)
    let clock = 0
    const embed = (value: string): Float32Array => value.includes('needle') ? basis(0) : basis(1)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed, now: () => clock++ })
    const needle = store.write({ kind: 'note', title: 'needle first', content: 'oldest' })
    for (let index = 0; index < 500; index++) store.write({ kind: 'note', title: `filler ${index}`, content: 'filler' })
    expect(store.reindexEmbeddings()).toBe(501)
    expect(store.searchVector('needle', { limit: 1 })[0]!.record.id).toBe(needle.id)
    store.close()
  })

  it('keeps vec rows consistent on update, delete, and clear', async () => {
    const root = await tempDir('vec-mutate')
    const { projectKey } = await normalizeProjectRoot(root)
    const embed = (value: string): Float32Array => value.includes('replacement') ? basis(1) : basis(0)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed })
    const rawDb = (store as unknown as { db: DatabaseSync }).db
    const vectorCount = (): number => Number((rawDb.prepare('SELECT COUNT(*) AS count FROM memory_vec').get() as { count: number }).count)
    const record = store.write({ kind: 'note', title: 'original', content: 'original' })
    expect(store.searchVector('original', { limit: 1 })[0]!.score).toBeCloseTo(1)
    expect(vectorCount()).toBe(1)
    store.update(record.id, { title: 'replacement', content: 'replacement' })
    expect(store.searchVector('replacement', { limit: 1 })[0]!.record.id).toBe(record.id)
    expect(store.searchVector('original', { limit: 1 })[0]!.score).toBeCloseTo(0)
    expect(vectorCount()).toBe(1)
    expect(store.delete(record.id)).toBe(true)
    expect(store.searchVector('replacement')).toEqual([])
    expect(vectorCount()).toBe(0)
    store.write({ kind: 'note', title: 'replacement', content: 'replacement' })
    expect(store.clear()).toBe(2)
    expect(store.searchVector('replacement')).toEqual([])
    expect(vectorCount()).toBe(0)
    store.close()
  })

  it('rolls back memory, full text, and vector changes when embedding fails', async () => {
    const root = await tempDir('vec-rollback')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: () => { throw new Error('embedding boom') } })
    expect(() => store.write({ kind: 'note', title: 'will rollback', content: 'body' })).toThrow('embedding boom')
    expect(store.list()).toEqual([])
    expect(store.searchFullText('rollback')).toEqual([])
    expect(store.count()).toBe(0)
    store.close()
  })

  it('skips a zero vector but keeps the record searchable by full text', async () => {
    const root = await tempDir('vec-zero')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: () => new Float32Array(8) })
    const record = store.write({ kind: 'note', title: 'zero vector', content: 'still readable' })
    expect(store.searchVector('zero vector')).toEqual([])
    expect(store.searchFullText('zero vector').map(hit => hit.record.id)).toContain(record.id)
    store.close()
  })

  it('does not mix embeddings after a model or dimension change until reindex', async () => {
    const root = await tempDir('vec-model-change')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'm.sqlite')
    const embedA = (value: string): Float32Array => value.includes('searchable') ? basis(0) : basis(1)
    const first = new SqliteMemoryStore({ filePath: file, projectKey, embeddingDimension: 8, embeddingModel: 'model-a', embedding: embedA })
    const record = first.write({ kind: 'note', title: 'searchable', content: 'body' })
    expect(first.searchVector('searchable', { limit: 1 })[0]!.record.id).toBe(record.id)
    first.close()
    const second = new SqliteMemoryStore({ filePath: file, projectKey, embeddingDimension: 8, embeddingModel: 'model-b', embedding: embedA })
    expect(second.searchVector('searchable')).toEqual([])
    expect(second.reindexEmbeddings()).toBe(1)
    expect(second.searchVector('searchable', { limit: 1 })[0]!.record.id).toBe(record.id)
    second.close()
    const embedC = (value: string): Float32Array => { const vector = new Float32Array(16); vector[value.includes('searchable') ? 0 : 1] = 1; return vector }
    const third = new SqliteMemoryStore({ filePath: file, projectKey, embeddingDimension: 16, embeddingModel: 'model-c', embedding: embedC })
    expect(third.searchVector('searchable')).toEqual([])
    expect(third.reindexEmbeddings()).toBe(1)
    expect(third.searchVector('searchable', { limit: 1 })[0]!.record.id).toBe(record.id)
    third.close()
  })

  it('keeps history and retired knowledge out of current recall before ranking, with revisions for repair', async () => {
    const root = await tempDir('recall')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, now: () => 1 })
    try {
      const fact = { kind: 'fact' as const, title: '旧规则', content: '旧规则', summary: '旧的说法' }
      const original = store.write(fact)
      expect(store.write(fact).id).toBe(original.id)
      const updated = store.update(original.id, { revision: 1, content: '库存按渠道恢复' })
      expect(updated).toMatchObject({ title: '库存按渠道恢复', summary: '', revision: 2 })
      expect(store.previousRevision(original.id, 1)).toEqual(original)
      expect(() => store.update(original.id, { revision: 1, content: '覆盖' })).toThrow('已变化')
      expect(() => store.delete(original.id, 1)).toThrow('已变化')
      expect(store.searchFullText('旧规则')).toEqual([])
      const retired = store.write({ kind: 'decision', title: '库存', content: '库存' })
      store.update(retired.id, { status: 'superseded', reason: '改为按渠道处理' })
      store.write({ kind: 'note', title: '库存', content: '库存', tags: [WORK_HISTORY_TAG] })
      const options = { knowledgeOnly: true, limit: 1 }
      expect(store.list(options)).toEqual([updated])
      expect(store.searchFullText('库存', options).map(hit => hit.record)).toEqual([updated])
      expect(store.searchFullText('按渠道', options).map(hit => hit.record)).toEqual([updated])
      expect(store.searchVector('库存', options).map(hit => hit.record)).toEqual([updated])
      expect(store.list({ ...options, status: 'superseded' })[0]?.id).toBe(retired.id)
      expect(store.getOverview()).toMatchObject({ total: 2, untaggedCount: 1 })
      store.clear()
      expect(store.previousRevision(original.id, 1)).toBeUndefined()
    } finally { store.close() }
  })

  it('upgrades a v4 project without losing knowledge, history or existing search indices', async () => {
    const root = await tempDir('upgrade-v4')
    const { projectKey } = await normalizeProjectRoot(root)
    const filePath = path.join(root, 'v4.sqlite')
    const original = new SqliteMemoryStore({ filePath, projectKey })
    const old = original.write({ kind: 'fact', title: '旧知识', content: '旧知识' })
    original.write({ kind: 'note', title: '历史', content: '过去的变更', tags: [WORK_HISTORY_TAG] })
    original.close()
    const legacy = new DatabaseSync(filePath)
    legacy.exec(`DROP TABLE memory_revisions; ALTER TABLE memories DROP COLUMN status;
      ALTER TABLE memories DROP COLUMN reason; ALTER TABLE memories DROP COLUMN revision; PRAGMA user_version = 4`)
    legacy.close()
    const migrated = new SqliteMemoryStore({ filePath, projectKey })
    try {
      expect(migrated.get(old.id)).toEqual(old)
      expect(migrated.searchFullText('旧知识')[0]?.record.id).toBe(old.id)
      expect(migrated.searchVector('旧知识')[0]?.record.id).toBe(old.id)
      expect(migrated.list({ tag: WORK_HISTORY_TAG })[0]?.content).toBe('过去的变更')
      migrated.update(old.id, { revision: 1, status: 'needs_review', reason: '新线索' })
      expect(migrated.previousRevision(old.id, 1)).toEqual(old)
    } finally { migrated.close() }
  })

  it('migrates a v1 memory database and rebuilds its vectors from text', async () => {
    const root = await tempDir('vec-migrate')
    const { projectKey } = await normalizeProjectRoot(root)
    const file = path.join(root, 'm.sqlite')
    const legacy = new DatabaseSync(file)
    legacy.exec(`CREATE TABLE memories (id TEXT PRIMARY KEY, project_key TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', source_session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
      CREATE VIRTUAL TABLE memory_fts USING fts5(memory_id UNINDEXED, title, summary, content, tags);
      CREATE TABLE memory_embeddings (memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE, model TEXT NOT NULL, dimension INTEGER NOT NULL, vector BLOB NOT NULL, generated_at INTEGER NOT NULL, version INTEGER NOT NULL, PRIMARY KEY(memory_id, model, version));
      PRAGMA user_version = 1`)
    legacy.prepare("INSERT INTO memories VALUES ('legacy-1', ?, 'fact', 'legacy searchable', '', 'legacy body', '[]', NULL, 1, 1, NULL)").run(projectKey)
    legacy.prepare("INSERT INTO memory_fts VALUES ('legacy-1', 'legacy searchable', '', 'legacy body', '')").run()
    legacy.prepare("INSERT INTO memory_embeddings VALUES ('legacy-1', ?, 8, ?, 1, 1)").run(MEMORY_EMBEDDING_MODEL, new Uint8Array(new Float32Array(8).buffer))
    legacy.close()
    const store = new SqliteMemoryStore({ filePath: file, projectKey, embeddingDimension: 8, embedding: (value: string): Float32Array => value.includes('searchable') ? basis(0) : basis(1) })
    expect(store.migrate()).toBe(MEMORY_SCHEMA_VERSION)
    expect(store.searchVector('searchable', { limit: 1 })[0]!.record.id).toBe('legacy-1')
    store.close()
    const reopened = new DatabaseSync(file)
    const legacyTable = reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'").get()
    expect(legacyTable).toBeUndefined()
    expect(reopened.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'work_histories'").get()).toBeUndefined()
    reopened.close()
  })
})

describe('memory store transfer snapshots', () => {
  it('lists every record and revision for transfer beyond the public 500-row list limit', async () => {
    const root = await tempDir('transfer-list')
    const { projectKey } = await normalizeProjectRoot(root)
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, now: (() => { let value = 0; return () => value++ })() })
    let firstId = ''
    for (let index = 0; index < 520; index++) {
      const record = store.write({ kind: 'note', title: `record ${index}`, content: `body ${index}` })
      if (index === 0) firstId = record.id
    }
    store.update(firstId, { revision: 1, content: 'revised body' })
    store.write({ kind: 'note', title: 'history', content: 'history body', tags: [WORK_HISTORY_TAG] })
    expect(store.list({ limit: 500 })).toHaveLength(500)
    const all = store.listTransferRecords(true)
    expect(all).toHaveLength(521)
    expect(all.filter(record => record.tags.includes(WORK_HISTORY_TAG))).toHaveLength(1)
    expect(all.find(record => record.id === firstId)?.revisions[0]?.content).toBe('body 0')
    expect(store.listTransferRecords(false)).toHaveLength(520)
    store.close()
  })

  it('classifies duplicates and conflicts, and rolls back the whole import when index generation fails', async () => {
    const root = await tempDir('transfer-import')
    const { projectKey } = await normalizeProjectRoot(root)
    const source = new SqliteMemoryStore({ filePath: path.join(root, 'source.sqlite'), projectKey })
    const original = source.write({ kind: 'fact', title: 'original', content: 'v1' })
    source.update(original.id, { revision: 1, content: 'v2' })
    const records = source.listTransferRecords(true)
    const target = new SqliteMemoryStore({ filePath: path.join(root, 'target.sqlite'), projectKey })
    expect(target.compareTransferRecords(records)).toMatchObject({ newCount: 1, duplicateCount: 0, conflictCount: 0 })
    expect(target.importTransferRecords(records)).toMatchObject({ added: 1, skippedDuplicates: 0, conflicts: 0 })
    expect(target.listTransferRecords(true)).toEqual(records)
    expect(target.compareTransferRecords(records)).toMatchObject({ newCount: 0, duplicateCount: 1, conflictCount: 0 })
    expect(target.importTransferRecords(records)).toMatchObject({ added: 0, skippedDuplicates: 1, conflicts: 0 })
    target.update(original.id, { revision: 2, content: 'local change' })
    expect(target.compareTransferRecords(records)).toMatchObject({ conflictCount: 1 })
    expect(target.importTransferRecords(records).conflictRecordIds).toEqual([original.id])
    expect(target.get(original.id)?.content).toBe('local change')
    target.close()

    const failing = new SqliteMemoryStore({ filePath: path.join(root, 'failing.sqlite'), projectKey, embedding: () => { throw new Error('embedding boom') } })
    expect(() => failing.importTransferRecords(records)).toThrow('embedding boom')
    expect(failing.listTransferRecords(true)).toEqual([])
    expect(failing.count()).toBe(0)
    failing.close()
    source.close()
  })
})
