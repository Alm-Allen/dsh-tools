import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { MemoryProposalService, MEMORY_RESULT_SOURCE_KIND } from '../src/host/memory/proposals.ts'
import { MemoryVectorExtensionError } from '../src/host/memory/store.ts'
import { normalizeProjectRoot, memoryDatabasePath } from '../src/host/memory/project-root.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})
async function tempDir(label: string): Promise<string> { const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-mem-${label}-`)); tempDirs.push(dir); return dir }

function contextFor(projectRoot: string | undefined, agents?: Map<string, unknown>) {
  return { get: (name: string) => name === 'workingDirectory' ? (projectRoot === undefined ? undefined : { get: (session: { header?: { cwd?: string } }) => session?.header?.cwd ?? projectRoot }) : name === 'agents' ? { get: (id: string) => agents?.get(id) } : undefined } as never
}

describe('memory service isolation', () => {
  it('writes to $DSH_HOME by project and never mixes projects', async () => {
    const home = await tempDir('home')
    process.env.DSH_HOME = home
    const projectA = await tempDir('proj-a')
    const projectB = await tempDir('proj-b')
    const service = new MemoryService(contextFor(projectA))
    const agentA = { id: 'a', session: { id: 'session-a', header: { cwd: projectA } } }
    const agentB = { id: 'b', session: { id: 'session-b', header: { cwd: projectB } } }
    await service.write(agentA, { kind: 'fact', title: 'Same title', content: 'alpha secret' })
    expect(await service.list(agentB)).toEqual([])
    const { projectKey } = await normalizeProjectRoot(projectA)
    await expect(fs.stat(memoryDatabasePath(projectKey, home))).resolves.toBeTruthy()
    expect((await service.searchFullText(agentA, 'secret'))[0]?.record.title).toBe('Same title')
    agentA.session.header.cwd = projectB
    expect(await service.list(agentA)).toEqual([])
    const otherHome = await tempDir('home-2')
    process.env.DSH_HOME = otherHome
    expect(await service.list(agentB)).toEqual([])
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

describe('memory proposal gateway', () => {
  it('queues memory_write as a pending proposal and writes only after the user decides', async () => {
    const home = await tempDir('proposal-home')
    process.env.DSH_HOME = home
    const project = await tempDir('proposal-project')
    const agents = new Map<string, { inject: ReturnType<typeof vi.fn> }>()
    const ctx = contextFor(project, agents)
    const service = new MemoryService(ctx)
    const proposals = new MemoryProposalService(ctx, service, path.join(home, 'proposals.json'), () => 42)
    const agent = { session: { id: 'main-session', header: { cwd: project } } }
    const proposed = await proposals.submit(agent, { sentence: '用户更喜欢简洁的回复。', kind: 'preference' })
    expect(proposed).toMatchObject({ sentence: '用户更喜欢简洁的回复。', kind: 'preference', question: '要记录这条记忆吗？' })
    expect(await service.list(agent)).toEqual([])
    expect((await proposals.listProposals()).proposals).toHaveLength(1)
    const inject = vi.fn()
    agents.set('main-session', { inject })
    expect(await proposals.decide(proposed.id, 'accept')).toBe('accepted')
    expect((await service.list(agent)).map(record => record.content)).toEqual(['用户更喜欢简洁的回复。'])
    expect(inject).toHaveBeenCalledTimes(1)
    const message = inject.mock.calls[0]![0] as { content?: Array<{ text?: string }>; source?: { kind?: string } }
    expect(message.source?.kind).toBe(MEMORY_RESULT_SOURCE_KIND)
    expect(message.content?.[0]?.text).toContain('用户同意并已保存')
    expect((await proposals.listProposals()).proposals).toEqual([])
    service.close()
  })

  it('rejects without writing, saves edits, and keeps feedback pending for the next message', async () => {
    const home = await tempDir('proposal-home-2')
    process.env.DSH_HOME = home
    const project = await tempDir('proposal-project-2')
    const agents = new Map<string, { inject: ReturnType<typeof vi.fn> }>()
    const ctx = contextFor(project, agents)
    const service = new MemoryService(ctx)
    const proposals = new MemoryProposalService(ctx, service, path.join(home, 'proposals.json'), () => 99)
    const agent = { session: { id: 'idle-session', header: { cwd: project } } }
    const rejected = await proposals.submit(agent, { sentence: '用户偏好深色主题。' })
    expect(await proposals.decide(rejected.id, 'skip')).toBe('rejected')
    expect(await service.list(agent)).toEqual([])
    const edited = await proposals.submit(agent, { sentence: '用户偏好深色主题。' })
    const inject = vi.fn()
    agents.set('idle-session', { inject })
    expect(await proposals.decide(edited.id, 'accept', '用户更喜欢深色主题。')).toBe('edited')
    expect((await service.list(agent)).map(record => record.content)).toEqual(['用户更喜欢深色主题。'])
    const texts = inject.mock.calls.map(call => (call[0] as { content?: Array<{ text?: string }> }).content?.[0]?.text ?? '')
    expect(texts.some(value => value.includes('用户拒绝保存'))).toBe(true)
    expect(texts.some(value => value.includes('用户编辑并已保存'))).toBe(true)
    expect(texts.join(' ')).toContain('用户更喜欢深色主题。')
    service.close()
  })

  it('keeps feedback pending while the session is idle and flushes it without waking on the next flush', async () => {
    const home = await tempDir('proposal-home-3')
    process.env.DSH_HOME = home
    const project = await tempDir('proposal-project-3')
    const agents = new Map<string, { inject: ReturnType<typeof vi.fn> }>()
    const ctx = contextFor(project, agents)
    const service = new MemoryService(ctx)
    const proposals = new MemoryProposalService(ctx, service, path.join(home, 'proposals.json'), () => 100)
    const agent = { session: { id: 'pending-session', header: { cwd: project } } }
    const proposed = await proposals.submit(agent, { sentence: '用户配置好了测试环境变量。' })
    expect(await proposals.decide(proposed.id, 'accept')).toBe('accepted')
    const inject = vi.fn()
    agents.set('pending-session', { inject })
    await proposals.flushFeedback()
    expect(inject).toHaveBeenCalledTimes(1)
    expect((inject.mock.calls[0]![0] as { source?: { kind?: string } }).source?.kind).toBe(MEMORY_RESULT_SOURCE_KIND)
    service.close()
  })

  it('dismisses a proposal without saving it or sending a result to the AI', async () => {
    const home = await tempDir('proposal-home-4')
    process.env.DSH_HOME = home
    const project = await tempDir('proposal-project-4')
    const agents = new Map<string, { inject: ReturnType<typeof vi.fn> }>()
    const ctx = contextFor(project, agents)
    const service = new MemoryService(ctx)
    const proposals = new MemoryProposalService(ctx, service, path.join(home, 'proposals.json'), () => 101)
    const agent = { session: { id: 'dismiss-session', header: { cwd: project } } }
    const proposed = await proposals.submit(agent, { sentence: '用户暂时不考虑保存这条记忆。' })
    const inject = vi.fn()
    agents.set('dismiss-session', { inject })
    expect(await proposals.decide(proposed.id, 'dismiss')).toBe('dismissed')
    expect((await proposals.listProposals()).proposals).toEqual([])
    expect(await service.list(agent)).toEqual([])
    await proposals.flushFeedback()
    expect(inject).not.toHaveBeenCalled()
    expect(await proposals.decide(proposed.id, 'dismiss')).toBe('dismissed')
    service.close()
  })

  it('queues work-history proposals separately and writes a tagged memory record only after accept', async () => {
    const home = await tempDir('work-history-proposal-home')
    process.env.DSH_HOME = home
    const project = await tempDir('work-history-proposal-project')
    const ctx = contextFor(project)
    const service = new MemoryService(ctx)
    const proposals = new MemoryProposalService(ctx, service, path.join(home, 'proposals.json'), () => 102)
    const agent = { session: { id: 'work-session', header: { cwd: project }, snapshotEvents: () => [{ type: 'turn/start', data: { turn: 4 } }] } }
    const proposed = await proposals.submitWorkHistory(agent, { content: '本轮完成接口改造。测试全部通过。' })
    expect(proposed).toMatchObject({ content: '本轮完成接口改造。测试全部通过。', question: '要记录这条工作历史吗？' })
    expect((await proposals.listProposals()).workHistoryProposals).toHaveLength(1)
    expect(await service.list(agent)).toEqual([])
    expect(await proposals.decide(proposed.id, 'accept')).toBe('accepted')
    expect(await service.list(agent)).toMatchObject([{ kind: 'note', title: '本轮完成接口改造。测试全部通过。', summary: '本轮完成接口改造。测试全部通过。', content: '本轮完成接口改造。测试全部通过。', sourceSessionId: 'work-session', tags: [WORK_HISTORY_TAG] }])
    expect(await service.list(agent, { tag: WORK_HISTORY_TAG })).toHaveLength(1)
    expect((await proposals.listProposals()).workHistoryProposals).toEqual([])
    service.close()
  })
})

describe('memory tools', () => {
  it('registers all memory tools and executes write/search through an Agent session', async () => {
    // MemoryService 会读 process.env.DSH_HOME，未隔离会把测试记录写进真实用户目录
    process.env.DSH_HOME = await tempDir('tools-home')
    const project = await tempDir('tools')
    const registered = new Map<string, { description?: string; execute(args: unknown, exec: unknown): Promise<unknown> }>()
    const ctx = {
      get: (name: string) => name === 'workingDirectory' ? { get: () => project } : undefined,
      on: () => () => {},
      systemPrompt: { section: () => () => {}, context: () => () => {} },
      tools: { register: (tool: { name: string; execute(args: unknown, exec: unknown): Promise<unknown> }) => { registered.set(tool.name, tool); return () => {} } },
      webServer: { register: () => () => {} },
    } as never
    const { installMemory } = await import('../src/host/memory/index.ts')
    const stop = installMemory(ctx)
    expect([...registered.keys()]).toEqual(expect.arrayContaining(['memory_write', 'memory_read', 'memory_update', 'memory_delete', 'memory_list', 'memory_search', 'memory_vector_search', 'work_history_write']))
    const agent = { session: { id: 's', header: { cwd: project } } }
    expect(registered.get('memory_write')!.description).toContain('the user may accept, edit, or reject it')
    expect(registered.get('memory_write')!.description).toContain('does not save the memory')
    expect(registered.get('memory_write')!.description).toContain('do not ask about or check whether it was accepted or saved')
    expect(registered.get('memory_write')!.description).toContain('do not follow up on the outcome')
    expect(registered.get('memory_write')!.description).toContain('Call this proactively')
    expect(registered.get('memory_write')!.description).toContain('通常用陈述句')
    expect(registered.get('memory_write')!.description).not.toContain('work_history')
    expect(registered.get('work_history_write')!.description).toContain('每轮结束前，思考一下是否需要记录工作历史')
    expect(registered.get('work_history_write')!.description).toContain('固定格式为分点记录')
    expect(registered.get('work_history_write')!.description).toContain('每一点都是一条陈述句')
    expect(registered.get('work_history_write')!.description).toContain('冷淡')
    expect(registered.get('work_history_write')!.description).toContain('重点写清本轮修改的内容')
    expect(registered.get('work_history_write')!.description).toContain('不要总在结尾追加')
    const written = await registered.get('memory_write')!.execute({ sentence: '项目记忆使用 SQLite FTS5。' }, { agent }) as { status: string; message: string; proposalId: string }
    expect(written.status).toBe('awaiting_user_confirmation')
    expect(written.message).toBe('已提交记忆提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认记忆已保存；继续工作即可。')
    expect(written.proposalId).toBeTruthy()
    const found = await registered.get('memory_search')!.execute({ query: 'SQLite' }, { agent }) as { hits: unknown[] }
    expect(found.hits).toHaveLength(0)
    const vector = await registered.get('memory_vector_search')!.execute({ query: 'SQLite' }, { agent }) as { hits: unknown[] }
    expect(vector.hits).toHaveLength(0)
    const listed = await registered.get('memory_list')!.execute({}, { agent }) as { memories: unknown[] }
    expect(listed.memories).toEqual([])
    const workHistoryWritten = await registered.get('work_history_write')!.execute({ content: '完成本轮改动。测试通过。' }, { agent }) as { status: string; message: string; proposalId: string }
    expect(workHistoryWritten.status).toBe('awaiting_user_confirmation')
    expect(workHistoryWritten.message).toContain('工作历史')
    expect(workHistoryWritten.proposalId).toBeTruthy()
    stop()
  })
})
