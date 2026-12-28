import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { researchMemory } from '../src/host/memory/memory-research.ts'
import { registerMemoryTools } from '../src/host/memory/tools.ts'
import { MEMORY_GUIDANCE } from '../src/host/memory/memory-reminder.ts'
import { WORK_HISTORY_PROMPT } from '../src/host/memory/work-history.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

type RegisteredTool = { name: string; description?: string; execute(args: unknown, exec: unknown): Promise<unknown> }

const tempDirs: string[] = []
const closers: Array<() => void> = []

afterEach(async () => {
  for (const close of closers.splice(0)) close()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-memory-project-tools-${label}-`))
  tempDirs.push(dir)
  return dir
}

async function setup(research = false) {
  const home = await tempDir('home')
  const root = await tempDir('root')
  const service = new MemoryService({ get: () => undefined } as never, { home: () => home })
  const registered = new Map<string, RegisteredTool>()
  const stream = vi.fn(async function* (_request: unknown) {
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ findings: [{ text: '相关结论', refs: [1] }], conflicts: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  type ToolSource = {
    get(name: string, scope?: unknown): RegisteredTool | undefined
    getAll(scope?: unknown): readonly RegisteredTool[]
  }
  const sources: ToolSource[] = []
  const ctx = {
    tools: {
      include: (source: ToolSource) => {
        sources.push(source)
        return () => {
          const index = sources.indexOf(source)
          if (index >= 0) sources.splice(index, 1)
        }
      },
    },
    llm: { isModelInCatalog: async () => true, stream },
  } as never
  const stop = registerMemoryTools(ctx, service, undefined, () => research ? { provider: 'p', model: 'reader' } : undefined)
  closers.push(() => { stop(); service.close() })
  const agent = { id: 'main', session: { id: 'main', header: { cwd: root, agentPreset: 'standard' } } }
  for (const tool of sources.flatMap(source => source.getAll(agent))) registered.set(tool.name, tool)
  const call = (name: string, args: unknown = {}, who: unknown = agent) => registered.get(name)!.execute(args, { agent: who })
  return { home, root, service, registered, agent, call, stream, ctx }
}

async function exists(target: string): Promise<boolean> {
  try { await fs.stat(target); return true } catch { return false }
}

describe('project-scoped memory tools', () => {
  it('keeps read-only tools side-effect free and creates an identity only on first write', async () => {
    const h = await setup()
    expect(await h.call('memory_projects')).toEqual({ projects: [] })
    expect(await h.call('memory_list')).toEqual({ memories: [] })
    expect(await h.call('memory_search', { query: 'alpha' })).toEqual({ hits: [] })
    expect(await h.call('memory_vector_search', { query: 'alpha' })).toEqual({ hits: [] })
    expect(await h.call('memory_read', { id: 'missing' })).toEqual({ found: false, project: '.' })
    expect(h.registered.has('memory_research')).toBe(false)
    expect(await exists(path.join(h.root, '.dsh', 'memory-id'))).toBe(false)

    const written = await h.call('memory_write', { sentence: 'root alpha', reason: 'observed', kind: 'fact' }) as { project: string; memory: { id: string; project: string } }
    expect(written).toMatchObject({ status: 'saved', project: '.', memory: { project: '.', content: 'root alpha' } })
    const idText = await fs.readFile(path.join(h.root, '.dsh', 'memory-id'), 'utf8')
    expect(idText.trim()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(await h.call('memory_projects')).toEqual({ projects: [{ project: '.', count: 1 }] })
  })

  it('queries a direct child created before its parent without silently expanding an unregistered scope', async () => {
    const h = await setup()
    const child = path.join(h.root, 'child')
    await fs.mkdir(child, { recursive: true })
    await h.call('memory_write', { sentence: 'test', reason: 'observed' }, { session: { header: { cwd: child, agentPreset: 'standard' } } })
    expect(await h.call('memory_list', { scope: 'subtree' })).toMatchObject({ memories: [{ project: 'child' }] })
    await expect(h.call('memory_list', { project: 'folder', scope: 'subtree' })).rejects.toThrow()
    await expect(h.call('memory_write', { project: '', sentence: 'no', reason: 'no' })).rejects.toThrow()
    expect(await exists(path.join(h.root, '.dsh'))).toBe(false)
  })

  it('routes explicit project paths across read, update, delete, search, vector and work history tools', async () => {
    const h = await setup(true)
    const rootRecord = await h.call('memory_write', { sentence: 'root alpha', reason: 'root evidence', kind: 'fact' }) as { memory: { id: string } }
    await fs.mkdir(path.join(h.root, 'docs'))
    await h.service.registerProjects(h.agent, ['docs'])
    const docsRecord = await h.call('memory_write', { sentence: 'docs alpha', reason: 'docs evidence', kind: 'fact', project: 'docs' }) as { project: string; memory: { id: string; project: string } }
    expect(docsRecord).toMatchObject({ project: 'docs', memory: { project: 'docs', content: 'docs alpha' } })
    const docsId = docsRecord.memory.id

    expect(await h.call('memory_list', { project: 'docs' })).toMatchObject({ memories: [{ id: docsId, project: 'docs' }] })
    expect(await h.call('memory_list')).toMatchObject({ memories: [{ id: rootRecord.memory.id, project: '.' }] })
    expect(await h.call('memory_search', { query: 'alpha', project: 'docs', scope: 'current' })).toMatchObject({ hits: [{ id: docsId, project: 'docs' }] })
    expect(await h.call('memory_vector_search', { query: 'alpha', project: 'docs', scope: 'current' })).toMatchObject({ hits: [{ id: docsId, project: 'docs' }] })
    expect(await h.call('memory_read', { id: docsId })).toEqual({ found: false, project: '.' })
    expect(await h.call('memory_read', { id: docsId, project: 'docs' })).toMatchObject({ found: true, project: 'docs', memory: { id: docsId, project: 'docs' } })
    expect(await h.call('memory_update', { id: docsId, revision: 1, reason: 'verified', sentence: 'docs alpha updated', project: 'docs' })).toMatchObject({ project: 'docs', memory: { id: docsId, content: 'docs alpha updated', revision: 2 } })
    expect(await h.call('memory_search', { query: 'updated', project: 'docs' })).toMatchObject({ hits: [{ id: docsId, project: 'docs' }] })
    const history = await h.call('work_history_write', { content: '- 修改 docs 文档。', project: 'docs' }) as { project: string; memory: { id: string; project: string } }
    expect(history).toMatchObject({ status: 'saved', project: 'docs', memory: { project: 'docs' } })
    expect(await h.call('memory_list', { tag: WORK_HISTORY_TAG, project: 'docs' })).toMatchObject({ memories: [{ id: history.memory.id, project: 'docs' }] })
    expect(await h.call('memory_list', { tag: WORK_HISTORY_TAG })).toEqual({ memories: [] })
    expect(await h.call('memory_delete', { id: docsId, revision: 2, project: 'docs' })).toMatchObject({ project: 'docs', deleted: true })
    expect(await h.call('memory_read', { id: docsId, project: 'docs' })).toMatchObject({ found: false })
  })

  it('limits subtree scopes to the current project and its physical direct children only', async () => {
    const h = await setup(true)
    const rootRecord = await h.call('memory_write', { sentence: 'root apple', reason: 'root evidence', kind: 'fact' }) as { memory: { id: string } }
    for (const name of ['docs', 'docs/nested', 'docs-other']) await fs.mkdir(path.join(h.root, ...name.split('/')), { recursive: true })
    await h.service.registerProjects(h.agent, ['docs', 'docs-other'])
    const childAgent = { id: 'child', session: { id: 'child', header: { cwd: path.join(h.root, 'docs'), agentPreset: 'standard' } } }
    const nestedAgent = { id: 'nested', session: { id: 'nested', header: { cwd: path.join(h.root, 'docs', 'nested'), agentPreset: 'standard' } } }
    await h.service.registerProjects(childAgent, ['nested'])
    const docsRecord = await h.call('memory_write', { sentence: 'docs apple', reason: 'docs evidence', kind: 'fact', project: 'docs' }) as { memory: { id: string } }
    const nestedRecord = await h.call('memory_write', { sentence: 'nested apple', reason: 'nested evidence', kind: 'fact' }, nestedAgent) as { memory: { id: string } }
    const otherRecord = await h.call('memory_write', { sentence: 'other apple', reason: 'other evidence', kind: 'fact', project: 'docs-other' }) as { memory: { id: string } }
    const listed = await h.call('memory_projects') as { projects: Array<{ project: string; count: number }> }
    expect(listed.projects).toHaveLength(3)
    expect(listed.projects).toEqual(expect.arrayContaining([{ project: '.', count: 1 }, { project: 'docs', count: 1 }, { project: 'docs-other', count: 1 }]))
    expect(listed.projects.some(item => item.project === 'docs/nested')).toBe(false)
    const childListed = await h.call('memory_projects', {}, childAgent) as { projects: Array<{ project: string; count: number }> }
    expect(new Set(childListed.projects.map(item => item.project))).toEqual(new Set(['.', 'nested']))

    const all = await h.call('memory_list', { scope: 'subtree', limit: 100 }) as { memories: Array<{ id: string; project: string }> }
    expect(new Set(all.memories.map(item => item.project))).toEqual(new Set(['.', 'docs', 'docs-other']))
    expect(new Set(all.memories.map(item => item.id))).toEqual(new Set([rootRecord.memory.id, docsRecord.memory.id, otherRecord.memory.id]))
    expect(await h.call('memory_list', {})).toMatchObject({ memories: [{ id: rootRecord.memory.id }] })

    const defaultSearch = await h.call('memory_search', { query: 'apple', limit: 100 }) as { hits: Array<{ project: string }> }
    expect(new Set(defaultSearch.hits.map(hit => hit.project))).toEqual(new Set(['.', 'docs', 'docs-other']))
    const defaultVector = await h.call('memory_vector_search', { query: 'apple', limit: 100 }) as { hits: Array<{ project: string }> }
    expect(new Set(defaultVector.hits.map(hit => hit.project))).toEqual(new Set(['.', 'docs', 'docs-other']))
    const docsOnly = await h.call('memory_search', { query: 'apple', project: 'docs', scope: 'current' }) as { hits: Array<{ project: string }> }
    expect(docsOnly.hits.map(hit => hit.project)).toEqual(['docs'])
    const docsTree = await h.call('memory_list', { project: 'docs', scope: 'subtree', limit: 100 }) as { memories: Array<{ id: string; project: string }> }
    expect(new Set(docsTree.memories.map(item => item.project))).toEqual(new Set(['docs']))
    expect(new Set(docsTree.memories.map(item => item.id))).toEqual(new Set([docsRecord.memory.id]))
    expect((await h.call('memory_search', { query: 'apple', scope: 'subtree', limit: 100 }) as { hits: Array<{ id: string }> }).hits).toHaveLength(3)
    expect((await h.call('memory_vector_search', { query: 'apple', scope: 'subtree', limit: 100 }) as { hits: Array<{ id: string }> }).hits).toHaveLength(3)
    expect(await h.call('memory_list', { scope: 'subtree', limit: 1 })).toHaveProperty('memories.length', 1)
    expect(await h.call('memory_search', { query: 'apple', scope: 'subtree', limit: 1 })).toHaveProperty('hits.length', 1)

    await expect(h.call('memory_list', { project: '../outside' })).rejects.toThrow()
    await expect(h.call('memory_list', { project: 'missing' })).rejects.toThrow()
    expect(await h.call('memory_list', {}, childAgent)).toMatchObject({ memories: [{ id: docsRecord.memory.id }] })
    const childSearch = await h.call('memory_search', { query: 'apple', limit: 100 }, childAgent) as { hits: Array<{ project: string }> }
    expect(new Set(childSearch.hits.map(hit => hit.project))).toEqual(new Set(['.', 'nested']))
    const childTree = await h.call('memory_list', { scope: 'subtree', limit: 100 }, childAgent) as { memories: Array<{ project: string }> }
    expect(new Set(childTree.memories.map(item => item.project))).toEqual(new Set(['.', 'nested']))
    await expect(h.call('memory_list', { project: 'docs-other' }, childAgent)).rejects.toThrow()
    expect(await h.call('memory_read', { id: rootRecord.memory.id }, childAgent)).toEqual({ found: false, project: '.' })
  })

  it('rejects every explicit project entry at a grandchild while keeping the record for its own project and direct parent', async () => {
    const h = await setup()
    await h.call('memory_write', { sentence: 'root record', reason: 'root evidence', kind: 'fact' })
    await fs.mkdir(path.join(h.root, 'docs', 'nested'), { recursive: true })
    const childAgent = { id: 'child', session: { id: 'child', header: { cwd: path.join(h.root, 'docs'), agentPreset: 'standard' } } }
    const nestedAgent = { id: 'nested', session: { id: 'nested', header: { cwd: path.join(h.root, 'docs', 'nested'), agentPreset: 'standard' } } }
    await h.service.registerProjects(h.agent, ['docs'])
    await h.service.registerProjects(childAgent, ['nested'])
    const nestedRecord = await h.call('memory_write', { sentence: 'nested secret', reason: 'nested evidence', kind: 'fact' }, nestedAgent) as { memory: { id: string } }
    const nestedId = nestedRecord.memory.id

    const denied: Array<[string, Record<string, unknown>]> = [
      ['memory_write', { sentence: 'blocked', reason: 'blocked', kind: 'fact', project: 'docs/nested' }],
      ['work_history_write', { content: '- blocked', project: 'docs/nested' }],
      ['memory_read', { id: nestedId, project: 'docs/nested' }],
      ['memory_update', { id: nestedId, revision: 1, reason: 'blocked', sentence: 'blocked', project: 'docs/nested' }],
      ['memory_delete', { id: nestedId, revision: 1, project: 'docs/nested' }],
      ['memory_list', { project: 'docs/nested', scope: 'subtree' }],
      ['memory_search', { query: 'nested secret', project: 'docs/nested', scope: 'subtree' }],
      ['memory_vector_search', { query: 'nested secret', project: 'docs/nested', scope: 'subtree' }],
    ]
    for (const [name, args] of denied) await expect(h.call(name, args)).rejects.toThrow('没有可访问')

    expect(await h.call('memory_read', { id: nestedId }, nestedAgent)).toMatchObject({ found: true, project: '.', memory: { content: 'nested secret', revision: 1 } })
    expect(await h.call('memory_read', { id: nestedId, project: 'nested' }, childAgent)).toMatchObject({ found: true, project: 'nested' })
    expect(await h.call('memory_read', { id: nestedId })).toEqual({ found: false, project: '.' })
    expect(await h.call('memory_list', {}, nestedAgent)).toMatchObject({ memories: [{ id: nestedId }] })
    expect(await h.service.getOverview(nestedAgent)).toMatchObject({ total: 1 })
  })

  it('rejects a research target outside the current visible window before calling the model', async () => {
    const h = await setup(true)
    await fs.mkdir(path.join(h.root, 'docs', 'nested'), { recursive: true })
    const childAgent = { id: 'child', session: { id: 'child', header: { cwd: path.join(h.root, 'docs'), agentPreset: 'standard' } } }
    const nestedAgent = { id: 'nested', session: { id: 'nested', header: { cwd: path.join(h.root, 'docs', 'nested'), agentPreset: 'standard' } } }
    await h.service.registerProjects(h.agent, ['docs'])
    await h.service.registerProjects(childAgent, ['nested'])
    await h.service.write(nestedAgent, { kind: 'fact', title: 'nested secret', content: 'nested secret' })
    const nestedContext = await h.service.contextFor(nestedAgent)
    await expect(researchMemory(h.ctx, h.service, h.agent, 'nested secret', {
      model: { provider: 'review', model: 'reader' }, signal: new AbortController().signal,
      target: { project: 'docs/nested', store: nestedContext.store },
    })).rejects.toThrow('没有可访问')
    expect(h.stream).not.toHaveBeenCalled()
  })

  it('limits research candidates to the explicit project and keeps sources labelled', async () => {
    const h = await setup(true)
    await h.call('memory_write', { sentence: 'root apple', reason: 'root evidence', kind: 'fact' })
    await fs.mkdir(path.join(h.root, 'docs'))
    await h.service.registerProjects(h.agent, ['docs'])
    const docsRecord = await h.call('memory_write', { sentence: 'docs apple', reason: 'docs evidence', kind: 'fact', project: 'docs' }) as { memory: { id: string } }
    const result = await h.call('memory_search', { query: 'fruit', project: 'docs', scope: 'current' })
    expect(result).toEqual({
      hits: [expect.objectContaining({ id: docsRecord.memory.id, project: 'docs', ref: 1 })],
      reviews: [{ project: 'docs', mode: 'research', partial: false, findings: [{ text: '相关结论', refs: [1] }], conflicts: [] }],
    })
    expect(JSON.stringify(h.stream.mock.calls[0])).not.toContain('root apple')
    const tree = await h.call('memory_search', { query: 'fruit', scope: 'subtree', limit: 1 })
    expect(tree).toMatchObject({ hits: [{ project: '.' }], reviews: [{ project: '.', partial: false, findings: [{ text: '相关结论', refs: [1] }] }] })
    expect(h.stream).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(h.stream.mock.calls[1])).not.toContain('docs apple')
  })

  it('filters candidates before sending, searches history explicitly and does not fall back to local hits', async () => {
    const h = await setup(true)
    await h.call('memory_write', { kind: 'fact', tags: ['api'], sentence: 'alpha included', reason: 'checked' })
    await h.call('memory_write', { kind: 'fact', tags: ['db'], sentence: 'alpha excluded tag', reason: 'checked' })
    await h.call('memory_write', { kind: 'note', tags: ['api'], sentence: 'alpha excluded kind', reason: 'checked' })
    await h.call('work_history_write', { content: '- alpha history' })
    const filters = { kind: 'fact', tag: 'api', query: 'alpha' }
    expect(await h.call('memory_search', filters)).toMatchObject({ hits: [{ content: 'alpha included' }] })
    expect(JSON.stringify(h.stream.mock.calls[0])).not.toMatch(/excluded|alpha history/)
    await h.call('memory_search', { query: 'alpha', tag: WORK_HISTORY_TAG })
    expect(JSON.stringify(h.stream.mock.calls[1])).toContain('alpha history')
    expect(JSON.stringify(h.stream.mock.calls[1])).not.toMatch(/included|excluded/)
    await h.call('memory_search', { query: 'alpha', includeHistory: true })
    expect(JSON.stringify(h.stream.mock.calls[2])).toContain('alpha history')
    expect(JSON.stringify(h.stream.mock.calls[2])).toContain('alpha included')
    h.stream.mockImplementationOnce(async function* () { throw new Error('unavailable') })
    expect(await h.call('memory_search', filters)).toMatchObject({ hits: [], reviews: [{ mode: 'unavailable' }] })
  })

  it('adds project guidance and the new tool names to prompts and the tool row registry', async () => {
    expect(MEMORY_GUIDANCE).toContain('memory_projects')
    expect(MEMORY_GUIDANCE).toContain('memory_register_projects')
    expect(MEMORY_GUIDANCE).toContain('Follow up with the project from each result')
    expect(MEMORY_GUIDANCE).toContain('direct subprojects only')
    expect(MEMORY_GUIDANCE).toContain('direct subprojects shown in the session memory overview')
    expect(MEMORY_GUIDANCE).not.toContain('all accessible registered descendants')
    expect(MEMORY_GUIDANCE).not.toContain('nested project tree')
    expect(MEMORY_GUIDANCE).toContain('if declined, do not retry')
    expect(WORK_HISTORY_PROMPT).toContain('按实际改动分别记录')
    const { MEMORY_TOOL_VIEW_NAMES } = await import('../src/client/memory/MemoryToolRow.tsx')
    expect(MEMORY_TOOL_VIEW_NAMES).toContain('memory_projects')
    expect(MEMORY_TOOL_VIEW_NAMES).toContain('memory_register_projects')
  })
})
