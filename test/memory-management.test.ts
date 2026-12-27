import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { SqliteMemoryStore } from '../src/host/memory/store.ts'
import { listManagedMemories, listMemoryProjectSummaries, parseMemoryManagementQuery, registerMemoryTransferRoute } from '../src/host/memory/management.ts'
import { normalizeProjectRoot } from '../src/host/memory/project-root.ts'
import { buildMemoryManagementUrl } from '../src/client/memory/management-api.ts'
import { en as memoryLocaleEn, zh as memoryLocaleZh } from '../src/client/memory/locales.ts'
import { DEFAULT_MEMORY_KIND_FILTER, getMemoryRecordSummary, groupMemoryRecordsByKind, hasMemorySearchQuery, memoryPageCount, memoryPageOffset, splitMemoryTags, toggleMemoryKindFilter } from '../src/client/memory/view-model.ts'
import { MEMORY_MANAGEMENT_PAGE_SIZE, MEMORY_MANAGEMENT_PATH, WORK_HISTORY_TAG, type MemoryRecordDto } from '../src/shared/memory-contracts.ts'
import { MEMORY_TRANSFER_PATH } from '../src/shared/memory-transfer.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})
async function tempDir(label: string): Promise<string> { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-mm-' + label + '-')); tempDirs.push(dir); return dir }

describe('memory management API contract', () => {
  it('shows a fixed type-filter anchor label regardless of the current selection', () => {
    expect(memoryLocaleZh.kindFilterLabel).toBe('类型选择')
    expect(memoryLocaleEn.kindFilterLabel).toBeTruthy()
  })

  it('builds list, fulltext and vector URLs without empty query parameters', () => {
    expect(buildMemoryManagementUrl({ projectKey: 'a'.repeat(64), mode: 'list' })).toBe(MEMORY_MANAGEMENT_PATH + '?project=' + 'a'.repeat(64))
    const url = new URL(buildMemoryManagementUrl({ projectKey: 'a'.repeat(64), query: '季度 报告', mode: 'vector', kind: 'decision', limit: 20, offset: 20 }), 'http://dsh.local')
    expect(url.searchParams.get('query')).toBe('季度 报告')
    expect(url.searchParams.get('mode')).toBe('vector')
    expect(url.searchParams.get('kind')).toBe('decision')
    expect(url.searchParams.get('limit')).toBe('20')
    expect(url.searchParams.get('offset')).toBe('20')
    expect(new URL(buildMemoryManagementUrl({ projectKey: 'a'.repeat(64), mode: 'list', offset: 0 }), 'http://dsh.local').searchParams.has('offset')).toBe(false)
    const multiple = new URL(buildMemoryManagementUrl({ projectKey: 'a'.repeat(64), mode: 'list', kinds: ['fact', 'work-history'] }), 'http://dsh.local')
    expect(multiple.searchParams.getAll('kind')).toEqual(['fact', 'work-history'])
  })

  it('parses and validates the management query', () => {
    expect(parseMemoryManagementQuery(new URLSearchParams('project=' + 'a'.repeat(64)))).toMatchObject({ mode: 'list', limit: 10, offset: 0 })
    expect(parseMemoryManagementQuery(new URLSearchParams('project=' + 'a'.repeat(64) + '&limit=20&offset=30'))).toMatchObject({ limit: 20, offset: 30 })
    expect(parseMemoryManagementQuery(new URLSearchParams('project=' + 'a'.repeat(64) + '&kind=fact&kind=work-history'))).toMatchObject({ kinds: ['fact', 'work-history'] })
    expect(parseMemoryManagementQuery(new URLSearchParams('project=' + 'a'.repeat(64) + '&kind=fact,note'))).toMatchObject({ kinds: ['fact', 'note'] })
    expect(() => parseMemoryManagementQuery(new URLSearchParams('project=x&mode=unknown'))).toThrow('检索模式')
    expect(() => parseMemoryManagementQuery(new URLSearchParams('project=x&mode=vector'))).toThrow('检索词')
    expect(() => parseMemoryManagementQuery(new URLSearchParams('project=x&kind=bad'))).toThrow('记忆类型')
    expect(() => parseMemoryManagementQuery(new URLSearchParams('project=x&offset=-1'))).toThrow('offset')
  })

  it('applies kind and tag filters inside vector search before its K limit', async () => {
    const root = await tempDir('filter-store')
    const { projectKey } = await normalizeProjectRoot(root)
    const embed = (value: string): Float32Array => {
      if (value.includes('query')) return Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])
      if (value.includes('closest noise')) return Float32Array.from([1, 0, 0, 0, 0, 0, 0, 0])
      if (value.includes('kind target')) return Float32Array.from([0.8, 0.2, 0, 0, 0, 0, 0, 0])
      return Float32Array.from([0.5, 0.5, 0, 0, 0, 0, 0, 0])
    }
    const store = new SqliteMemoryStore({ filePath: path.join(root, 'm.sqlite'), projectKey, embeddingDimension: 8, embedding: embed })
    store.write({ kind: 'note', title: 'closest noise', content: 'x', tags: ['noise'] })
    const fact = store.write({ kind: 'fact', title: 'kind target', content: 'x', tags: ['wanted'] })
    const service = { getStore: () => store, listProjects: () => [{ projectKey, rootPath: null, count: 2, updatedAt: 1 }] } as unknown as MemoryService
    const filtered = listManagedMemories(service, { projectKey, mode: 'vector', query: 'query', kind: 'fact', tag: 'wanted', limit: 1 })
    expect(filtered.records.map(record => record.id)).toEqual([fact.id])
    store.close()
  })

  it('rejects cross-origin memory transfer requests before reading their body', async () => {
    let handler: ((request: unknown, response: unknown) => Promise<void>) | undefined
    const context = { webServer: { register: (route: { handler: (request: unknown, response: unknown) => Promise<void> }) => { handler = route.handler; return () => undefined } } }
    registerMemoryTransferRoute(context as never, {} as never)
    const response = { status: 0, writeHead(status: number) { this.status = status }, end() {} }
    await handler!({ url: MEMORY_TRANSFER_PATH, method: 'POST', headers: { host: 'localhost:3000', origin: 'https://evil.example' } }, response)
    expect(response.status).toBe(403)
  })

  it('lists projects and searches managed records through the shared store', async () => {
    const home = await tempDir('home')
    process.env.DSH_HOME = home
    const project = await tempDir('project')
    const ctx = { get: (name: string) => name === 'workingDirectory' ? { get: () => project } : undefined } as never
    const service = new MemoryService(ctx)
    const agent = { id: 's', session: { id: 's', header: { cwd: project } } }
    const record = await service.write(agent, { kind: 'decision', title: 'Use SQLite', summary: 'Store memories in SQLite', content: 'Project memory uses SQLite FTS5 and vectors.', tags: ['db'] })
    const projectId = (await fs.readFile(path.join(project, '.dsh', 'memory-id'), 'utf8')).trim()
    const projectKey = createHash('sha256').update(projectId, 'utf8').digest('hex')
    expect(service.listProjects()).toEqual([expect.objectContaining({ projectKey, projectId, count: 1 })])
    expect(listMemoryProjectSummaries(service)[0]!.projectId).toBe(projectId)
    const listed = listManagedMemories(service, { projectKey, mode: 'list', limit: 100 })
    expect(listed.total).toBe(1)
    expect(listed.records[0]).toMatchObject({ id: record.id, title: 'Use SQLite', kind: 'decision', tags: ['db'] })
    expect(listManagedMemories(service, { projectKey, mode: 'fulltext', query: 'SQLite', limit: 100 }).records.map(item => item.id)).toEqual([record.id])
    expect(listManagedMemories(service, { projectKey, mode: 'vector', query: 'SQLite', limit: 100 }).records.length).toBeGreaterThan(0)
    await service.clear(agent)
    expect(service.listProjects()).toEqual([expect.objectContaining({ projectKey, projectId, count: 0, updatedAt: null })])
    expect(listManagedMemories(service, { projectKey, mode: 'list', limit: 100 }).records).toEqual([])
    service.close()
  })

  it('paginates managed memories with a default page size of 10 and keeps filtered totals', async () => {
    const home = await tempDir('home-pagination')
    process.env.DSH_HOME = home
    const project = await tempDir('project-pagination')
    const ctx = { get: (name: string) => name === 'workingDirectory' ? { get: () => project } : undefined } as never
    const service = new MemoryService(ctx)
    const agent = { id: 's', session: { id: 's', header: { cwd: project } } }
    for (let index = 0; index < 25; index++) {
      await service.write(agent, { kind: index % 2 === 0 ? 'fact' : 'note', title: 'Record ' + String(index), content: 'Unique content ' + String(index) })
    }
    const projectId = (await fs.readFile(path.join(project, '.dsh', 'memory-id'), 'utf8')).trim()
    const projectKey = createHash('sha256').update(projectId, 'utf8').digest('hex')
    expect(MEMORY_MANAGEMENT_PAGE_SIZE).toBe(10)
    const first = listManagedMemories(service, { projectKey, mode: 'list' })
    expect(first.records).toHaveLength(10)
    expect(first.total).toBe(25)
    const second = listManagedMemories(service, { projectKey, mode: 'list', offset: 10, limit: 10 })
    expect(second.records).toHaveLength(10)
    const third = listManagedMemories(service, { projectKey, mode: 'list', offset: 20, limit: 10 })
    expect(third.records).toHaveLength(5)
    expect(new Set([...first.records, ...second.records, ...third.records].map(record => record.id)).size).toBe(25)
    const facts = listManagedMemories(service, { projectKey, mode: 'list', kind: 'fact', limit: 10 })
    expect(facts.total).toBe(13)
    expect(facts.records).toHaveLength(10)
    expect(facts.records.every(record => record.kind === 'fact')).toBe(true)
    service.close()
  })

  it('lists work-history records through the same management query and tag filter', async () => {
    const home = await tempDir('home-work-history')
    process.env.DSH_HOME = home
    const project = await tempDir('project-work-history')
    const ctx = { get: (name: string) => name === 'workingDirectory' ? { get: () => project } : undefined } as never
    const service = new MemoryService(ctx)
    const agent = { id: 's', session: { id: 's', header: { cwd: project } } }
    const record = await service.write(agent, { kind: 'note', title: '工作历史', content: '本轮完成接口改造。测试通过。', tags: [WORK_HISTORY_TAG] })
    const projectId = (await fs.readFile(path.join(project, '.dsh', 'memory-id'), 'utf8')).trim()
    const projectKey = createHash('sha256').update(projectId, 'utf8').digest('hex')
    const listed = listManagedMemories(service, { projectKey, mode: 'list', limit: 100 })
    expect(listed.total).toBe(1)
    expect(listed.records[0]).toMatchObject({ id: record.id, tags: [WORK_HISTORY_TAG] })
    expect(listManagedMemories(service, { projectKey, mode: 'list', tag: WORK_HISTORY_TAG, limit: 100 }).records.map(item => item.id)).toEqual([record.id])
    expect(listManagedMemories(service, { projectKey, mode: 'list', kinds: ['work-history'], limit: 100 }).records.map(item => item.id)).toEqual([record.id])
    const note = await service.write(agent, { kind: 'note', title: '普通笔记', content: '不是工作历史。' })
    expect(listManagedMemories(service, { projectKey, mode: 'list', kinds: ['note'], limit: 100 }).records.map(item => item.id)).toEqual([note.id])
    expect(listManagedMemories(service, { projectKey, mode: 'list', kinds: ['note', 'work-history'], limit: 100 }).total).toBe(2)
    service.close()
  })
})

describe('memory manager view model', () => {
  const record = (id: string, kind: MemoryRecordDto['kind']): MemoryRecordDto => ({ id, kind, title: id, summary: '', content: '', tags: [], status: 'active', revision: 1, reason: '', createdAt: 1, updatedAt: 1 })
  it('groups records by kind in stable display order', () => {
    const groups = groupMemoryRecordsByKind([record('n', 'note'), record('f', 'fact'), record('f2', 'fact')])
    expect(groups.map(group => [group.kind, group.records.map(item => item.id)])).toEqual([['fact', ['f', 'f2']], ['note', ['n']]])
  })
  it('defaults the kind multi-select to every kind except work history and toggles a kind', () => {
    expect(DEFAULT_MEMORY_KIND_FILTER).toEqual(['fact', 'decision', 'preference', 'reference', 'note'])
    expect(DEFAULT_MEMORY_KIND_FILTER).not.toContain('work-history')
    expect(toggleMemoryKindFilter(DEFAULT_MEMORY_KIND_FILTER, 'work-history')).toContain('work-history')
    expect(toggleMemoryKindFilter(['fact'], 'fact')).toEqual(['fact'])
  })
  it('splits tags on commas and newlines without duplicates', () => {
    expect(splitMemoryTags(' db, sqlite，性能\n db ')).toEqual(['db', 'sqlite', '性能'])
  })
  it('calculates the default memory page count and offset', () => {
    expect(memoryPageCount(0)).toBe(1)
    expect(memoryPageCount(10)).toBe(1)
    expect(memoryPageCount(11)).toBe(2)
    expect(memoryPageOffset(1)).toBe(0)
    expect(memoryPageOffset(3)).toBe(20)
  })
  it('only enables search mode switching when there is a search text or submitted query', () => {
    expect(hasMemorySearchQuery('', '')).toBe(false)
    expect(hasMemorySearchQuery('   ', '')).toBe(false)
    expect(hasMemorySearchQuery(' SQLite ', '')).toBe(true)
    expect(hasMemorySearchQuery('', 'SQLite')).toBe(true)
  })
  it('omits a summary that only repeats the start of the content and hides summaries while expanded', () => {
    const workHistory = { ...record('wh', 'note'), summary: '- 第一点\n- 第二点', content: '- 第一点\n- 第二点\n- 第三点' }
    expect(getMemoryRecordSummary(workHistory, false)).toBe('')
    expect(getMemoryRecordSummary(workHistory, true)).toBe('')
    const separate = { ...record('fact', 'fact'), summary: 'SQLite 存储', content: '项目记忆使用 SQLite 存储。' }
    expect(getMemoryRecordSummary(separate, false)).toBe('SQLite 存储')
    expect(getMemoryRecordSummary(separate, true)).toBe('')
  })
})
