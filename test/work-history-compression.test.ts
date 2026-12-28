import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { registerMemoryTools } from '../src/host/memory/tools.ts'
import { normalizeProjectRoot } from '../src/host/memory/project-root.ts'
import { WORK_HISTORY_COMPRESSION_MAX_ITEMS, WORK_HISTORY_COMPRESSION_MIN_ITEMS, WORK_HISTORY_COMPRESSION_SYSTEM, WORK_HISTORY_COMPRESSION_THRESHOLD, WorkHistoryCompressor, parseWorkHistoryCompressionOutput } from '../src/host/memory/work-history-compression.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-whc-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

function streamFor(text: string): () => AsyncIterable<unknown> {
  return async function* () {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function contextFor(project: string, stream: (options: unknown) => AsyncIterable<unknown>): never {
  const mainAgent = { model: { current: () => ({ provider: 'main-provider', model: 'main-model', reasoningEffort: 'high' }) } }
  return {
    get: (name: string) => name === 'workingDirectory' ? { get: () => project } : name === 'agents' ? { get: (id: string) => id === 'main-session' ? mainAgent : undefined } : undefined,
    llm: { stream, isModelInCatalog: async () => true, resolveModelInfo: async () => ({ reasoning: { efforts: [] } }) },
    logger: { warn: vi.fn() },
  } as never
}

describe('work history compression', () => {
  it('parses only a 2-5 item JSON string array and allows a fenced reply', () => {
    expect(WORK_HISTORY_COMPRESSION_THRESHOLD).toBe(60)
    expect(WORK_HISTORY_COMPRESSION_MIN_ITEMS).toBe(2)
    expect(WORK_HISTORY_COMPRESSION_MAX_ITEMS).toBe(5)
    expect(parseWorkHistoryCompressionOutput('["- 甲", "- 乙"]')).toEqual(['- 甲', '- 乙'])
    expect(parseWorkHistoryCompressionOutput('```json\n["- 甲", "- 乙"]\n```')).toEqual(['- 甲', '- 乙'])
    expect(parseWorkHistoryCompressionOutput('{"items":["- 甲","- 乙"]}')).toEqual(['- 甲', '- 乙'])
    expect(parseWorkHistoryCompressionOutput('[]')).toBeUndefined()
    expect(parseWorkHistoryCompressionOutput('["- 1"]')).toBeUndefined()
    expect(parseWorkHistoryCompressionOutput('["- 1","- 2","- 3","- 4","- 5"]')).toHaveLength(5)
    expect(parseWorkHistoryCompressionOutput('["- 1","- 2","- 3","- 4","- 5","- 6"]')).toBeUndefined()
    expect(parseWorkHistoryCompressionOutput('not json')).toBeUndefined()
  })

  it('compresses at the 60-record threshold with the main model and no conversation context or tools', async () => {
    const home = await tempDir('home')
    process.env.DSH_HOME = home
    const project = await tempDir('project')
    const { projectKey } = await normalizeProjectRoot(project)
    const compressedContent = ['- 合并后的工作历史（一）。', '- 合并后的工作历史（二）。']
    const stream = vi.fn((_options: unknown) => streamFor(JSON.stringify(compressedContent))())
    const ctx = contextFor(project, stream)
    const service = new MemoryService(ctx)
    const store = service.getStore(projectKey)
    store.write({ kind: 'fact', title: '保留这一条', content: '普通记忆不能丢', tags: [] })
    const originalIds: string[] = []
    for (let i = 0; i < 60; i++) {
      const record = store.write({ kind: 'note', title: `工作历史 ${i}`, content: `- 第 ${i} 条工作历史。`, tags: [WORK_HISTORY_TAG], sourceSessionId: 'main-session' })
      originalIds.push(record.id)
    }
    const compressor = new WorkHistoryCompressor(ctx, service)
    expect(await compressor.compress(projectKey, 'main-session')).toBe(true)
    expect(stream).toHaveBeenCalledTimes(1)
    const options = stream.mock.calls[0]![0] as Record<string, unknown>
    expect(options).toMatchObject({ provider: 'main-provider', model: 'main-model', reasoningEffort: 'high', purpose: 'work-history-compression', tools: [], system: WORK_HISTORY_COMPRESSION_SYSTEM })
    expect(options).not.toHaveProperty('sessionId')
    expect(Array.isArray(options.messages) && (options.messages as unknown[]).length === 1).toBe(true)
    const message = (options.messages as Array<{ role: string; content: Array<{ text: string }> }>)[0]!
    expect(message.role).toBe('user')
    expect(message.content[0]!.text).toContain('第 0 条工作历史')
    expect(message.content[0]!.text).toContain('第 59 条工作历史')
    const after = store.list({ tag: WORK_HISTORY_TAG, limit: 500 })
    expect(after).toHaveLength(2)
    expect(after.map(record => record.content).sort()).toEqual([...compressedContent].sort())
    expect(after.every(record => record.tags.length === 1 && record.tags[0] === WORK_HISTORY_TAG)).toBe(true)
    expect(originalIds.every(id => store.get(id) === undefined)).toBe(true)
    expect(store.list().some(record => record.title === '保留这一条')).toBe(true)
    service.close()
  })

  it('does not call the model below 60 records and leaves records intact when the reply is invalid', async () => {
    const home = await tempDir('home-2')
    process.env.DSH_HOME = home
    const project = await tempDir('project-2')
    const { projectKey } = await normalizeProjectRoot(project)
    const stream = vi.fn((_options: unknown) => streamFor('not json')())
    const ctx = contextFor(project, stream)
    const service = new MemoryService(ctx)
    const store = service.getStore(projectKey)
    for (let i = 0; i < 59; i++) store.write({ kind: 'note', title: `工作历史 ${i}`, content: `- 第 ${i} 条工作历史。`, tags: [WORK_HISTORY_TAG] })
    const compressor = new WorkHistoryCompressor(ctx, service)
    expect(await compressor.compress(projectKey, 'main-session')).toBe(false)
    expect(stream).not.toHaveBeenCalled()
    store.write({ kind: 'note', title: '工作历史 59', content: '- 第 59 条工作历史。', tags: [WORK_HISTORY_TAG] })
    expect(await compressor.compress(projectKey, 'main-session')).toBe(false)
    expect(store.list({ tag: WORK_HISTORY_TAG, limit: 500 })).toHaveLength(60)
    service.close()
  })

  it('uses the configured memory model before the session model', async () => {
    const home = await tempDir('home-configured')
    process.env.DSH_HOME = home
    const project = await tempDir('project-configured')
    const { projectKey } = await normalizeProjectRoot(project)
    const compressedContent = ['- 合并一。', '- 合并二。']
    const stream = vi.fn((_options: unknown) => streamFor(JSON.stringify(compressedContent))())
    const ctx = contextFor(project, stream)
    const service = new MemoryService(ctx)
    const store = service.getStore(projectKey)
    for (let i = 0; i < 60; i++) store.write({ kind: 'note', title: `工作历史 ${i}`, content: `- 第 ${i} 条。`, tags: [WORK_HISTORY_TAG] })
    const compressor = new WorkHistoryCompressor(ctx, service, { model: () => ({ provider: 'memory-provider', model: 'memory-model' }) })
    expect(await compressor.compress(projectKey, 'main-session')).toBe(true)
    expect(stream.mock.calls[0]![0]).toMatchObject({ provider: 'memory-provider', model: 'memory-model' })
    service.close()
  })

  it('work_history_write saves directly and notifies the compressor', async () => {
    const home = await tempDir('home-3')
    process.env.DSH_HOME = home
    const project = await tempDir('project-3')
    const service = new MemoryService(contextFor(project, streamFor('[]')))
    const calls: Array<[string, string]> = []
    const registered = new Map<string, { execute(args: unknown, exec: unknown): Promise<unknown> }>()
    type ToolSource = {
      getAll(scope?: unknown): readonly { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }[]
    }
    const sources: ToolSource[] = []
    const ctx = contextFor(project, streamFor('[]')) as unknown as { tools: { include: (source: ToolSource) => () => void } }
    ctx.tools = { include: source => { sources.push(source); return () => undefined } }
    const stop = registerMemoryTools(ctx as never, service, (projectKey, sessionId) => { calls.push([projectKey, sessionId]) })
    const agent = { session: { id: 'main-session', header: { cwd: project, agentPreset: 'standard' } } }
    for (const tool of sources.flatMap(source => source.getAll(agent))) registered.set(tool.name, tool)
    const result = await registered.get('work_history_write')!.execute({ content: '- 一条工作历史。' }, { agent }) as { status: string; message: string; memory: { content: string } }
    expect(result).toMatchObject({ status: 'saved', message: '已保存这条工作历史。', memory: { content: '- 一条工作历史。' } })
    expect(await service.list(agent, { tag: WORK_HISTORY_TAG })).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0]![1]).toBe('main-session')
    expect(calls[0]![0]).toMatch(/^[0-9a-f]{64}$/)
    stop()
    service.close()
  })
})
