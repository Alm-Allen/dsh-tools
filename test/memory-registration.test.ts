import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Config } from '../src/index.ts'
import { MemoryService } from '../src/host/memory/service.ts'
import { registerMemoryProjectRegistration } from '../src/host/memory/registration.ts'
import {
  MEMORY_PROJECT_REGISTRATION_QUESTION_ID,
  MEMORY_PROJECT_REGISTRATION_TIMEOUT_MS,
  MEMORY_REGISTER_PROJECTS_TOOL_NAME,
} from '../src/shared/memory-registration.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-registration-${label}-`))
  tempDirs.push(dir)
  return dir
}

function workingDirectory(projectRoot: string) {
  return { get: (session: { header?: { cwd?: string } }) => session?.header?.cwd ?? projectRoot }
}

interface ToolLike {
  readonly name: string
  readonly description: string
  execute(args: unknown, exec: unknown): Promise<unknown>
}

function createContext(projectRoot: string, userQuestions?: { ask: (request: unknown) => Promise<unknown> }) {
  const tools = new Map<string, ToolLike>()
  const ctx = {
    get: (name: string) => name === 'workingDirectory' ? workingDirectory(projectRoot) : name === 'userQuestions' ? userQuestions : undefined,
    tools: { register: (tool: ToolLike) => { tools.set(tool.name, tool); return () => {} } },
  } as never
  return { ctx, tools }
}

function agentFor(projectRoot: string, sessionId = 'session-a') {
  return { id: sessionId, session: { id: sessionId, header: { cwd: projectRoot } } }
}

async function setup(projectRoot: string) {
  process.env.DSH_HOME = await tempDir('home')
  await fs.mkdir(path.join(projectRoot, 'packages', 'a'), { recursive: true })
  await fs.mkdir(path.join(projectRoot, 'packages', 'b'), { recursive: true })
  await fs.mkdir(path.join(projectRoot, 'packages', 'c'), { recursive: true })
}

function answer(selected: readonly string[]) {
  return { answers: [{ id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID, selected }] }
}

describe('memory_register_projects host registration', () => {
  it('全新根目录首次显式登记自动建当前根身份，不要求先写记忆', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    const ask = vi.fn(async () => answer(['packages/a']))
    const { ctx, tools } = createContext(projectRoot, { ask })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    expect(await service.findContext(agent)).toBeUndefined()
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
    const result = await tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    expect(result).toMatchObject({ status: 'registered', registeredProjects: ['packages/a'] })
    expect(await service.findContext(agent)).toBeDefined()
    stop(); service.close()
  })

  it('新目录取消、目标无效或没有确认界面时不创建任何项目标记', async () => {
    const projectRoot = await tempDir('unregistered')
    await setup(projectRoot)
    for (const questions of [undefined, { ask: async () => answer([]) }]) {
      const { ctx, tools } = createContext(projectRoot, questions)
      const service = new MemoryService(ctx)
      const stop = registerMemoryProjectRegistration(ctx, service)
      const tool = tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!
      const agent = agentFor(projectRoot)
      await expect(tool.execute({ projects: ['../outside'] }, { agent })).rejects.toThrow()
      expect(await tool.execute({ projects: ['packages/a'] }, { agent })).toMatchObject({ status: questions ? 'rejected' : 'unavailable' })
      await expect(fs.stat(path.join(projectRoot, '.dsh'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(fs.stat(path.join(projectRoot, 'packages/a/.dsh'))).rejects.toMatchObject({ code: 'ENOENT' })
      stop(); service.close()
    }
  })

  it('默认策略是 ask，支持 auto 与 disabled', () => {
    expect(Config({}).memoryProjectRegistrationPolicy?.get()).toBe('ask')
    expect(Config({ memoryProjectRegistrationPolicy: 'auto' }).memoryProjectRegistrationPolicy?.get()).toBe('auto')
    expect(Config({ memoryProjectRegistrationPolicy: 'disabled' }).memoryProjectRegistrationPolicy?.get()).toBe('disabled')
  })

  it('ask 策略先校验快照，只登记用户勾选的原请求子集', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    await fs.mkdir(path.join(projectRoot, 'a'))
    await fs.mkdir(path.join(projectRoot, 'b'))
    const ask = vi.fn(async (_request: unknown) => answer(['a']))
    const { ctx, tools } = createContext(projectRoot, { ask })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
    const tool = tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!
    expect(tool.description).toContain('registeredProjects')
    const result = await tool.execute({ projects: ['a', 'b'] }, { agent })
    expect(result).toMatchObject({ status: 'registered', registeredProjects: ['a'] })
    expect(ask).toHaveBeenCalledTimes(1)
    const request = ask.mock.calls[0]![0] as { timeoutMs: number; questions: Array<{ id: string; multiSelect: boolean; options: Array<{ label: string }> }> }
    expect(request.timeoutMs).toBe(MEMORY_PROJECT_REGISTRATION_TIMEOUT_MS)
    expect(request.questions[0]).toMatchObject({ id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID, multiSelect: true })
    expect(request.questions[0]!.options.map(option => option.label)).toEqual(['a', 'b'])
    const accessible = await service.accessibleProjects(agent)
    expect(accessible.map(item => item.project)).toContain('a')
    expect(accessible.map(item => item.project)).not.toContain('b')
    stop(); service.close()
  })

  it('拒绝原请求之外的答案，不把模型或前端文字当成授权', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    const ask = vi.fn(async () => answer(['packages/a', '../escape']))
    const { ctx, tools } = createContext(projectRoot, { ask })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
    const result = await tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    expect(result).toMatchObject({ status: 'rejected', registeredProjects: [] })
    expect((await service.accessibleProjects(agent)).map(item => item.project)).toEqual(['.'])
    stop(); service.close()
  })

  it('超时、取消和卸载都明确返回且不登记', async () => {
    for (const [code, expected] of [['ASK_TIMED_OUT', 'timeout'], ['ASK_CANCELLED', 'cancelled']] as const) {
      const projectRoot = await tempDir('project')
      await setup(projectRoot)
      const ask = vi.fn(async () => { throw Object.assign(new Error(code), { code }) })
      const { ctx, tools } = createContext(projectRoot, { ask })
      const service = new MemoryService(ctx)
      const agent = agentFor(projectRoot)
      await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
      const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
      const result = await tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
      expect(result).toMatchObject({ status: expected, registeredProjects: [] })
      expect((await service.accessibleProjects(agent)).map(item => item.project)).toEqual(['.'])
      stop(); service.close()
    }
  })

  it('auto 不询问用户直接登记，disabled 完全不校验', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    const { ctx, tools } = createContext(projectRoot, { ask: vi.fn(async () => answer([])) })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'auto')
    const autoResult = await tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    expect(autoResult).toMatchObject({ status: 'registered', registeredProjects: ['packages/a'] })
    stop(); service.close()

    const secondRoot = await tempDir('project')
    await setup(secondRoot)
    const disabled = createContext(secondRoot)
    const disabledService = new MemoryService(disabled.ctx)
    const validate = vi.spyOn(disabledService, 'validateProjects')
    const stopDisabled = registerMemoryProjectRegistration(disabled.ctx, disabledService, () => 'disabled')
    const disabledResult = await disabled.tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent: agentFor(secondRoot) })
    expect(disabledResult).toMatchObject({ status: 'disabled' })
    expect(validate).not.toHaveBeenCalled()
    stopDisabled(); disabledService.close()
  })

  it('确认期间根目录切换返回 stale 且不登记', async () => {
    const projectRoot = await tempDir('project')
    const otherRoot = await tempDir('other-project')
    await setup(projectRoot); await setup(otherRoot)
    const { ctx, tools } = createContext(projectRoot, { ask: vi.fn() })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    await service.write(agentFor(otherRoot, 'other-session'), { kind: 'note', title: 'other', content: 'other' })
    const ask = vi.fn(async () => { agent.session.header.cwd = otherRoot; return answer(['packages/a']) })
    const withAsk = createContext(projectRoot, { ask })
    const askService = new MemoryService(withAsk.ctx)
    const stop = registerMemoryProjectRegistration(withAsk.ctx, askService, () => 'ask')
    const result = await withAsk.tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    expect(result).toMatchObject({ status: 'stale', registeredProjects: [] })
    expect((await service.accessibleProjects(agentFor(projectRoot))).map(item => item.project)).toEqual(['.'])
    stop(); askService.close(); service.close()
  })

  it('未处理的 ask 阻塞期间，同一会话再次调用被拒绝且不会发起第二个确认', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    let release: ((value: unknown) => void) | undefined
    const ask = vi.fn(() => new Promise(resolve => { release = resolve }))
    const { ctx, tools } = createContext(projectRoot, { ask })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
    const tool = tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!
    const first = tool.execute({ projects: ['packages/a'] }, { agent })
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    const second = await tool.execute({ projects: ['packages/b'] }, { agent })
    expect(second).toMatchObject({ status: 'rejected', registeredProjects: [] })
    expect(ask).toHaveBeenCalledTimes(1)
    release!(answer(['packages/a']))
    await expect(first).resolves.toMatchObject({ status: 'registered', registeredProjects: ['packages/a'] })
    stop(); service.close()
  })

  it('插件卸载时中止等待并明确返回取消，不登记', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    const ask = vi.fn((request: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      request.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'ASK_ABORTED' })), { once: true })
    }))
    const { ctx, tools } = createContext(projectRoot, { ask })
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => 'ask')
    const pending = tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1))
    stop()
    const result = await pending as { status: string; message: string }
    expect(result.status).toBe('cancelled')
    expect(result.message).toContain('卸载')
    expect((await service.accessibleProjects(agent)).map(item => item.project)).toEqual(['.'])
    service.close()
  })

  it('缺少 userQuestions 时 ask 返回 unavailable 而非自动登记', async () => {
    const projectRoot = await tempDir('project')
    await setup(projectRoot)
    const { ctx, tools } = createContext(projectRoot)
    const service = new MemoryService(ctx)
    const agent = agentFor(projectRoot)
    await service.write(agent, { kind: 'note', title: 'root', content: 'root' })
    const stop = registerMemoryProjectRegistration(ctx, service, () => undefined)
    const result = await tools.get(MEMORY_REGISTER_PROJECTS_TOOL_NAME)!.execute({ projects: ['packages/a'] }, { agent })
    expect(result).toMatchObject({ status: 'unavailable', registeredProjects: [] })
    expect((await service.accessibleProjects(agent)).map(item => item.project)).toEqual(['.'])
    stop(); service.close()
  })
})
