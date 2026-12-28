import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { MemoryVectorExtensionError } from '../src/host/memory/store.ts'
import { normalizeProjectRoot, memoryDatabasePath } from '../src/host/memory/project-root.ts'
import { projectKeyForId } from '../src/host/memory/identity.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})
async function tempDir(label: string): Promise<string> { const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-mem-${label}-`)); tempDirs.push(dir); return dir }

function contextFor(projectRoot: string | undefined) {
  return { get: (name: string) => name === 'workingDirectory' ? (projectRoot === undefined ? undefined : { get: (session: { header?: { cwd?: string } }) => session?.header?.cwd ?? projectRoot }) : undefined } as never
}

describe('memory service isolation', () => {
  it('writes each project to its own UUID identity under $DSH_HOME and never mixes projects', async () => {
    const home = await tempDir('home')
    process.env.DSH_HOME = home
    const projectA = await tempDir('proj-a')
    const projectB = await tempDir('proj-b')
    const service = new MemoryService(contextFor(projectA))
    const agentA = { id: 'a', session: { id: 'session-a', header: { cwd: projectA } } }
    const agentB = { id: 'b', session: { id: 'session-b', header: { cwd: projectB } } }
    const recordA = await service.write(agentA, { kind: 'fact', title: 'Same title', content: 'alpha secret' })
    const markerA = (await fs.readFile(path.join(projectA, '.dsh', 'memory-id'), 'utf8')).trim()
    expect(recordA.projectKey).toBe(projectKeyForId(markerA)!)
    expect(await service.findContext(agentB)).toBeUndefined()
    expect(await service.list(agentB)).toEqual([])
    await expect(fs.stat(memoryDatabasePath(recordA.projectKey, home))).resolves.toBeTruthy()
    expect((await service.searchFullText(agentA, 'secret'))[0]?.record.title).toBe('Same title')
    const recordB = await service.write(agentB, { kind: 'fact', title: 'Other', content: 'beta' })
    expect(recordB.projectKey).not.toBe(recordA.projectKey)
    expect((await service.list(agentB)).map(record => record.content)).toEqual(['beta'])
    agentA.session.header.cwd = projectB
    expect((await service.contextFor(agentA)).projectKey).toBe(recordB.projectKey)
    expect((await service.list(agentA)).map(record => record.content)).toEqual(['beta'])
    const otherHome = await tempDir('home-2')
    process.env.DSH_HOME = otherHome
    await expect(service.findContext(agentB)).rejects.toThrow('未登记')
    service.close()
  })

  it('rejects a Session without a reliable project root', async () => {
    const service = new MemoryService(contextFor(undefined))
    await expect(service.write({ session: { id: 'no-root', header: {} } }, { kind: 'note', title: 'x', content: 'y' })).rejects.toThrow('项目根')
    service.close()
  })

  it('rethrows a sqlite-vec extension load failure from listProjects instead of showing no memories', async () => {
    const home = await tempDir('extension-error-home')
    process.env.DSH_HOME = home
    const project = await tempDir('extension-error-project')
    const agent = { id: 's', session: { id: 's', header: { cwd: project } } }
    const created = new MemoryService(contextFor(project))
    await created.write(agent, { kind: 'note', title: 'exists', content: 'stored' })
    created.close()
    const service = new MemoryService(contextFor(project))
    vi.spyOn(service, 'getStore').mockImplementation(() => { throw new MemoryVectorExtensionError('无法加载 sqlite-vec 扩展：simulated') })
    expect(() => service.listProjects()).toThrow(MemoryVectorExtensionError)
    service.close()
  })
})

describe('memory tools', () => {
  it('registers all memory tools and executes write/search through an Agent session', async () => {
    // MemoryService 会读 process.env.DSH_HOME，未隔离会把测试记录写进真实用户目录
    process.env.DSH_HOME = await tempDir('tools-home')
    const project = await tempDir('tools')
    const researchModel = vi.fn(() => ({ provider: 'review', model: 'reader' }))
    const stream = vi.fn(async function* () {
      yield { type: 'text-delta', index: 0, text: JSON.stringify({ findings: [{ text: '命中记忆', refs: [1] }], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    type RegisteredTool = { name: string; description?: string; execute(args: unknown, exec: unknown): Promise<unknown> }
    type ToolSource = { getAll(scope?: unknown): readonly RegisteredTool[] }
    const registered = new Map<string, RegisteredTool>()
    const sources: ToolSource[] = []
    const ctx = {
      get: (name: string) => name === 'workingDirectory' ? { get: () => project } : undefined,
      on: () => () => {},
      systemPrompt: { section: () => () => {}, context: () => () => {} },
      tools: {
        include: (source: ToolSource) => { sources.push(source); return () => {} },
        guard: () => () => {},
      },
      webServer: { register: () => () => {} },
      llm: { isModelInCatalog: async () => true, stream },
    } as never
    const { installMemory } = await import('../src/host/memory/index.ts')
    const stop = installMemory(ctx, {
      memoryMaintenanceEnabled: { get: () => false }, memoryModelRoute: { get: researchModel },
    })
    const agent = { session: { id: 's', header: { cwd: project, agentPreset: 'standard' } } }
    for (const tool of sources.flatMap(source => source.getAll(agent))) registered.set(tool.name, tool)
    expect([...registered.keys()]).toEqual(expect.arrayContaining(['memory_write', 'memory_read', 'memory_update', 'memory_delete', 'memory_list', 'memory_search', 'memory_vector_search', 'work_history_write']))
    expect(registered.has('memory_research')).toBe(false)
    const call = (name: string, args: unknown) => registered.get(name)!.execute(args, { agent })
    const data = { sentence: '项目记忆使用 SQLite FTS5。', reason: '检索路径已核实', kind: 'fact' }
    const written = await call('memory_write', data) as { memory: { id: string } }
    expect(written).toMatchObject({ status: 'saved', memory: { status: 'active', revision: 1, reason: data.reason } })
    const id = written.memory.id
    expect(await call('memory_write', data)).toMatchObject({ memory: { id } })
    await expect(call('memory_write', { ...data, tags: [' work-history '] })).rejects.toThrow('work-history')
    expect(await call('memory_vector_search', { query: 'SQLite' })).toMatchObject({ hits: [{ id }] })
    expect(stream).not.toHaveBeenCalled()
    expect(await call('memory_search', { query: 'SQLite' })).toMatchObject({ hits: [{ id }], reviews: [{ mode: 'research' }] })
    expect(stream).toHaveBeenCalledWith(expect.objectContaining({ provider: 'review', model: 'reader' }))
    researchModel.mockReturnValueOnce({ provider: 'review', model: ' ' })
    expect(await call('memory_search', { query: 'SQLite' })).toMatchObject({ hits: [], reviews: [{ mode: 'unavailable' }] })
    expect(stream).toHaveBeenCalledTimes(1)
    agent.model = { current: () => ({ provider: 'session-provider', model: 'session-model', reasoningEffort: 'high' }) }
    researchModel.mockReturnValueOnce({ provider: '', model: '' })
    expect(await call('memory_search', { query: 'SQLite' })).toMatchObject({ hits: [{ id }], reviews: [{ mode: 'research' }] })
    expect(stream).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'session-provider', model: 'session-model', reasoningEffort: 'high' }))
    expect(stream).toHaveBeenCalledTimes(2)
    const flagged = { id, revision: 1, status: 'needs_review', reason: '是否还在使用 FTS5 有待核实' }
    expect(await call('memory_update', flagged)).toMatchObject({ memory: { status: 'needs_review', revision: 2 } })
    expect(await call('memory_list', { status: 'needs_review' })).toMatchObject({ memories: [{ id }] })
    await expect(call('memory_update', flagged)).rejects.toThrow('已变化')
    const sentence = '只在全文检索时使用 FTS5。'
    expect(await call('memory_update', { id, revision: 2, status: 'active', reason: '已核实', sentence })).toMatchObject({ memory: { title: sentence, content: sentence, status: 'active', revision: 3 } })
    expect(await call('memory_read', { id, revision: 1 })).toMatchObject({ memory: { content: data.sentence } })
    expect(await call('memory_search', { query: 'SQLite' })).toMatchObject({ hits: [{ id }] })
    expect(stream).toHaveBeenCalledTimes(3)
    await call('memory_update', { id, revision: 3, status: 'superseded', reason: '已取代' })
    expect(await call('memory_search', { query: 'SQLite' })).toEqual({ hits: [] })
    expect(stream).toHaveBeenCalledTimes(3)
    expect(await call('memory_list', {})).toEqual({ memories: [] })
    expect(await call('memory_list', { status: 'superseded' })).toMatchObject({ memories: [{ id }] })
    const workHistoryWritten = await registered.get('work_history_write')!.execute({ content: '完成本轮改动。测试通过。' }, { agent }) as { status: string; message: string; memory: { content: string } }
    expect(workHistoryWritten.status).toBe('saved')
    expect(workHistoryWritten.message).toBe('已保存这条工作历史。')
    expect(workHistoryWritten.memory.content).toBe('完成本轮改动。测试通过。')
    expect(await call('memory_list', {})).toEqual({ memories: [] })
    const history = await call('memory_list', { tag: WORK_HISTORY_TAG }) as { memories: Array<{ id: string }> }
    expect(history.memories).toHaveLength(1)
    expect(await call('memory_search', { query: '完成' })).toEqual({ hits: [] })
    expect(await call('memory_search', { query: '完成', includeHistory: true })).toMatchObject({ hits: [{ id: history.memories[0]!.id }] })
    expect(stream).toHaveBeenCalledTimes(4)
    const attempt = { id: history.memories[0]!.id, revision: 1, reason: '历史不代表现状' }
    await expect(call('memory_update', attempt)).rejects.toThrow('工作历史')
    await expect(call('memory_delete', attempt)).rejects.toThrow('工作历史')
    stop()
  })
})
