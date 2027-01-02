import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { advisorSubagentToolRestriction } from '../src/host/advisor/index.ts'
import { advisorSubagentAllowedToolNames } from '../src/host/advisor/subagent.ts'
import {
  installGitBashTakeover,
  isFullAccess,
  isMainAgent,
  type GitBashDetectorLike,
  type GitBashTakeoverConfig,
} from '../src/host/git-bash-takeover.ts'

vi.mock('../src/host/windows-env-cache.ts', () => ({
  createWindowsEnvironmentCache: () => ({ read: async () => undefined, dispose: () => undefined }),
}))

const BASH_PATH = 'C:\\App\\Git\\bin\\bash.exe'

interface FakeAgentOptions {
  id?: string
  mode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  status?: 'idle' | 'running'
  main?: boolean
  advisor?: boolean
}

interface RestrictionRecord {
  filter: { deny?: readonly string[]; allow?: readonly string[] }
  disposed: boolean
}

function createFakeAgent(options: FakeAgentOptions = {}) {
  const main = options.main !== false
  const restrictions: RestrictionRecord[] = []
  const session = {
    header: {
      id: options.id ?? 'main-session',
      origin: main ? 'user' : 'subagent',
      agentPreset: options.advisor ? 'dsh-tools-advisor' : undefined,
      delegationDepth: 0,
    },
    mode: options.mode ?? 'danger-full-access',
  }
  const agent = {
    id: session.header.id,
    status: options.status ?? 'idle',
    options: { subagentDepth: main ? 0 : 1 },
    session,
    ctx: {
      tools: {
        restrict(filter: RestrictionRecord['filter']) {
          const record = { filter, disposed: false }
          restrictions.push(record)
          return () => { record.disposed = true }
        },
      },
    },
  }
  return { agent, session, restrictions }
}

function activeRestrictions(agent: { restrictions: RestrictionRecord[] }) {
  return agent.restrictions.filter(record => !record.disposed).map(record => record.filter)
}

function createHarness(initialAgents: ReturnType<typeof createFakeAgent>[] = []) {
  const listeners = new Map<string, Set<(...args: never[]) => unknown>>()
  const registered: Array<{ name: string; parameters: unknown; execute: unknown }> = []
  const registrations: Array<{ disposed: boolean }> = []
  const warn = vi.fn()
  const spawn = vi.fn((_spec: SubprocessSpawnSpec) => { throw new Error('unexpected spawn') })
  const ensure = vi.fn(async () => 'C:\\work')
  const collect = vi.fn(() => ({ DSH_SESSION_ID: 'session-1' }))
  let registerError: Error | undefined
  let jobScope: ((scope: { jobs: unknown }) => () => void) | undefined
  let unload: (() => void) | undefined
  const controller = { runtime: { name: 'tool-jobs' }, isReady: false, ctx: {} }
  let currentTool: ((scope?: object) => typeof registered[number]) | undefined
  const ctx = {
    [Context.components]: { values: () => [{ ...controller.runtime, fibers: [controller] }] },
    inject(names: string[], mount: typeof jobScope) {
      expect(names).toEqual(['jobs'])
      jobScope = mount
      return { dispose() { unload?.(); jobScope = undefined } }
    },
    get(name: string) {
      if (name === 'agents') return { list: () => initialAgents.map(item => item.agent) }
      return undefined
    },
    on(event: string, listener: (...args: never[]) => unknown) {
      const set = listeners.get(event) ?? new Set<(...args: never[]) => unknown>()
      set.add(listener)
      listeners.set(event, set)
      return () => { set.delete(listener) }
    },
    tools: {
      include(source: { getAll(scope?: object): typeof registered; get(name: string, scope?: object): typeof registered[number] }) {
        if (registerError !== undefined) throw registerError
        currentTool = scope => source.getAll(scope)[0]
        expect(source.get('bash')).toBe(currentTool())
        registered.push(currentTool())
        const record = { disposed: false }
        registrations.push(record)
        return () => { record.disposed = true }
      },
    },
    sandboxPolicy: { resolve: ({ session }: { session: { mode: string } }) => ({ mode: session.mode }) },
    logger: { warn },
    subprocess: { spawn },
    workingDirectory: { ensure },
    shellEnv: { collect },
  }
  const emit = (event: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(...args as never[])
  }
  return {
    ctx,
    warn,
    spawn,
    ensure,
    collect,
    registered,
    registrations,
    emit,
    toolFor: (scope: object) => currentTool?.(scope),
    mountJobs(jobs: unknown) { unload = jobScope?.({ jobs }) },
    unmountJobs() { unload?.(); unload = undefined },
    controller(active: boolean) {
      controller.isReady = active
      emit('internal/status', controller)
    },
    listenerCount: (event: string) => listeners.get(event)?.size ?? 0,
    setRegisterError: (error: Error | undefined) => { registerError = error },
  }
}

function createDetector(initialPath: string | null = BASH_PATH) {
  let foundPath: string | undefined = initialPath === null ? undefined : initialPath
  const detect = vi.fn(async (_enabled: boolean, _path: string | undefined, _signal?: AbortSignal) => foundPath)
  const revalidate = vi.fn(async (candidate: string, _signal?: AbortSignal) => candidate === foundPath ? candidate : undefined)
  const invalidate = vi.fn()
  const detector: GitBashDetectorLike = { detect, revalidate, invalidate }
  return {
    detector,
    detect,
    revalidate,
    invalidate,
    setFound: (path: string | undefined) => { foundPath = path },
  }
}

function createConfig() {
  const switches = { enabled: true, path: '' }
  const config: GitBashTakeoverConfig = {
    gitBashShellTakeover: { get: () => switches.enabled },
    gitBashPath: { get: () => switches.path },
  }
  return { config, switches }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function runContext(agent: unknown) {
  const signal = new AbortController().signal
  return {
    agent,
    signal,
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'bash',
    deferContext: vi.fn(),
    concludeTurn: vi.fn(),
  } as never
}

describe('Git Bash main-agent predicate', () => {
  it('accepts only a non-subagent root and rejects subagent, advisor preset, and delegation depth', () => {
    expect(isMainAgent({ session: { header: { origin: 'user', delegationDepth: 0 } }, options: { subagentDepth: 0 } })).toBe(true)
    expect(isMainAgent({ session: { header: { origin: 'subagent', delegationDepth: 0 } }, options: { subagentDepth: 0 } })).toBe(false)
    expect(isMainAgent({ session: { header: { origin: 'user', agentPreset: 'dsh-tools-advisor', delegationDepth: 0 } }, options: { subagentDepth: 0 } })).toBe(false)
    expect(isMainAgent({ session: { header: { origin: 'user', delegationDepth: 1 } }, options: { subagentDepth: 0 } })).toBe(false)
    expect(isMainAgent({ session: { header: { origin: 'user', delegationDepth: 0 } }, options: { subagentDepth: 1 } })).toBe(false)
    expect(isMainAgent(undefined)).toBe(false)
  })
})

describe('Git Bash takeover routing', () => {
  it('does not register bash or restrict pwsh while detection has not found Git Bash', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector(null)
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(harness.registered).toHaveLength(0)
    expect(activeRestrictions(main)).toEqual([])
    expect(harness.warn).toHaveBeenCalled()
    stop()
  })

  it('registers bash and denies pwsh for an idle main Agent in danger-full-access', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(harness.registered.map(tool => tool.name)).toEqual(['bash'])
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    expect(JSON.stringify(harness.registered[0]?.parameters)).not.toContain('run_in_background')
    stop()
  })

  it('switches job declarations per agent without replacing an in-flight binding or releasing masks', async () => {
    const first = createFakeAgent({ id: 'first' })
    const second = createFakeAgent({ id: 'second' })
    const harness = createHarness([first, second])
    const stop = installGitBashTakeover(harness.ctx as never, {}, { detector: createDetector().detector, platform: 'win32' })
    await flush()
    const foreground = harness.toolFor(first.agent)
    harness.mountJobs({ start: vi.fn() })
    expect(harness.toolFor(first.agent)).toBe(foreground)
    harness.controller(true)
    const background = harness.toolFor(first.agent)
    expect(background?.parameters).toHaveProperty('properties.run_in_background.type', 'boolean')
    expect(JSON.stringify(background?.parameters)).toContain('moves to the background')
    expect(JSON.stringify(foreground?.parameters)).toContain('kills the command')
    first.agent.status = 'running'
    harness.unmountJobs()
    expect(harness.toolFor(first.agent)).toBe(background)
    expect(harness.toolFor(second.agent)).toBe(foreground)
    const stale = background as unknown as { execute(args: unknown, exec: unknown): Promise<unknown> }
    await expect(stale.execute({ command: 'pwd', run_in_background: true }, runContext(first.agent))).rejects.toThrow('background jobs unavailable')
    harness.emit('session/event', first.session, { type: 'step/end' })
    expect(harness.toolFor(first.agent)).toBe(foreground)
    harness.mountJobs({ start: vi.fn() })
    expect(harness.toolFor(second.agent)).toBe(background)
    harness.controller(false)
    expect(harness.toolFor(second.agent)).toBe(foreground)
    expect(harness.registrations).toEqual([{ disposed: false }])
    expect(activeRestrictions(first)).toEqual([{ deny: ['pwsh'] }])
    expect(first.restrictions).toHaveLength(1)
    stop()
    expect(harness.listenerCount('internal/status')).toBe(0)
    expect(harness.listenerCount('tools/execute')).toBe(0)
    expect(harness.registrations[0].disposed).toBe(true)
    expect(activeRestrictions(first)).toEqual([])
  })

  it('keeps pwsh and hides bash for restricted main Agents and ordinary subagents', async () => {
    const fullMain = createFakeAgent({ id: 'full', mode: 'danger-full-access' })
    const limitedMain = createFakeAgent({ id: 'limited', mode: 'workspace-write' })
    const readOnlyMain = createFakeAgent({ id: 'readonly', mode: 'read-only' })
    const subagent = createFakeAgent({ id: 'child', mode: 'danger-full-access', main: false })
    const harness = createHarness([fullMain, limitedMain, readOnlyMain, subagent])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(activeRestrictions(fullMain)).toEqual([{ deny: ['pwsh'] }])
    expect(activeRestrictions(limitedMain)).toEqual([{ deny: ['bash'] }])
    expect(activeRestrictions(readOnlyMain)).toEqual([{ deny: ['bash'] }])
    expect(activeRestrictions(subagent)).toEqual([{ deny: ['bash'] }])
    stop()
  })

  it('switches the private advisor whitelist, never starts jobs and rechecks access before execution', async () => {
    const advisor = createFakeAgent({ id: 'advisor', main: false, advisor: true })
    const release = advisorSubagentToolRestriction(advisor.agent)!
    const harness = createHarness([advisor])
    const detection = createDetector(null)
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const allowed = () => activeRestrictions(advisor).find(filter => filter.allow)?.allow
    expect(allowed()).toEqual(advisorSubagentAllowedToolNames())
    detection.setFound(BASH_PATH)
    harness.emit('loader/volatile-update', [['gitBashShellTakeover']])
    await flush()
    expect(allowed()).toEqual(advisorSubagentAllowedToolNames('win32', true))
    harness.mountJobs({})
    harness.controller(true)
    const tool = harness.toolFor(advisor.agent) as unknown as { parameters: { properties: object }; execute: (args: unknown, exec: unknown) => Promise<unknown> }
    expect(tool.parameters.properties).not.toHaveProperty('run_in_background')
    advisor.agent.status = 'running'
    advisor.session.mode = 'read-only'
    harness.emit('session/event', advisor.session, { type: 'sandbox/mode' })
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext(advisor.agent))).rejects.toThrow('danger-full-access')
    expect(harness.spawn).not.toHaveBeenCalled()
    harness.emit('session/event', advisor.session, { type: 'step/end' })
    expect(allowed()).toEqual(advisorSubagentAllowedToolNames())
    advisor.session.mode = 'danger-full-access'
    harness.emit('session/event', advisor.session, { type: 'step/end' })
    expect(allowed()).toContain('bash')
    stop()
    expect(allowed()).toEqual(advisorSubagentAllowedToolNames())
    release()
    expect(activeRestrictions(advisor)).toEqual([])
  })

  it('switches masks on sandbox/mode while idle', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    main.session.mode = 'workspace-write'
    harness.emit('session/event', main.session, { type: 'sandbox/mode', data: { mode: 'workspace-write' } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['bash'] }])
    expect(main.restrictions.filter(record => record.disposed)).toHaveLength(1)
    main.session.mode = 'danger-full-access'
    harness.emit('session/event', main.session, { type: 'sandbox/mode', data: { mode: 'danger-full-access' } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    stop()
  })

  it('defers a mode mask change during a step until step/end and rejects a stale bash call without spawning', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const tool = harness.registered[0] as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }
    main.agent.status = 'running'
    main.session.mode = 'workspace-write'
    harness.emit('session/event', main.session, { type: 'sandbox/mode', data: { mode: 'workspace-write' } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext(main.agent))).rejects.toThrow('danger-full-access')
    expect(harness.spawn).not.toHaveBeenCalled()
    harness.emit('session/event', main.session, { type: 'step/end', data: { turn: 1, step: 1 } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['bash'] }])
    expect(main.agent.status).toBe('running')

    main.session.mode = 'danger-full-access'
    harness.emit('session/event', main.session, { type: 'sandbox/mode', data: { mode: 'danger-full-access' } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['bash'] }])
    harness.emit('session/event', main.session, { type: 'step/end', data: { turn: 1, step: 2 } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    stop()
  })

  it('also applies a deferred mask change when the Agent becomes idle', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    main.agent.status = 'running'
    main.session.mode = 'workspace-write'
    harness.emit('session/event', main.session, { type: 'sandbox/mode', data: { mode: 'workspace-write' } })
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    main.agent.status = 'idle'
    harness.emit('agent/status', { agent: main.agent, status: 'idle' })
    expect(activeRestrictions(main)).toEqual([{ deny: ['bash'] }])
    stop()
  })

  it('routes a newly created Agent and releases its restriction on disposal', async () => {
    const harness = createHarness([])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(harness.registered).toHaveLength(1)
    const created = createFakeAgent({ id: 'new-main' })
    harness.emit('agent/created', { agent: created.agent, source: 'startup' })
    expect(activeRestrictions(created)).toEqual([{ deny: ['pwsh'] }])
    harness.emit('agent/disposed', { agent: created.agent })
    expect(activeRestrictions(created)).toEqual([])
    stop()
  })

  it('does not add any restriction or overwrite an existing bash tool when registration is refused', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    harness.setRegisterError(new Error('bash already registered'))
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(activeRestrictions(main)).toEqual([])
    expect(harness.warn).toHaveBeenCalledWith(expect.stringContaining('bash 工具注册失败'))
    stop()
  })

  it('releases the registration and all restrictions when config is disabled while idle and can re-enable', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config, switches } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    switches.enabled = false
    detection.setFound(undefined)
    harness.emit('loader/volatile-update', [['gitBashShellTakeover']])
    await flush()
    expect(detection.detect).toHaveBeenLastCalledWith(false, '', expect.any(AbortSignal))
    expect(harness.registrations[0]?.disposed).toBe(true)
    expect(activeRestrictions(main)).toEqual([])
    switches.enabled = true
    detection.setFound(BASH_PATH)
    harness.emit('loader/volatile-update', [['gitBashShellTakeover']])
    await flush()
    expect(harness.registered).toHaveLength(2)
    expect(harness.registrations[1]?.disposed).toBe(false)
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    stop()
    expect(harness.registrations[1]?.disposed).toBe(true)
    expect(activeRestrictions(main)).toEqual([])
  })

  it('defers config deactivation cleanup during a step and rejects bash until step/end restores pwsh', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config, switches } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const tool = harness.registered[0] as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }
    main.agent.status = 'running'
    switches.enabled = false
    detection.setFound(undefined)
    harness.emit('loader/volatile-update', [['gitBashShellTakeover']])
    await flush()
    expect(harness.registrations[0]?.disposed).toBe(false)
    expect(activeRestrictions(main)).toEqual([{ deny: ['pwsh'] }])
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext(main.agent))).rejects.toThrow('not available')
    expect(harness.spawn).not.toHaveBeenCalled()
    harness.emit('session/event', main.session, { type: 'step/end', data: { turn: 1, step: 1 } })
    expect(harness.registrations[0]?.disposed).toBe(true)
    expect(activeRestrictions(main)).toEqual([])
    stop()
  })

  it('rejects a stale bash call when the cached Git Bash disappears and cleans up at step/end', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const tool = harness.registered[0] as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }
    main.agent.status = 'running'
    detection.revalidate.mockResolvedValueOnce(undefined)
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext(main.agent))).rejects.toThrow('no longer available')
    expect(harness.spawn).not.toHaveBeenCalled()
    expect(detection.invalidate).toHaveBeenCalled()
    expect(harness.registrations[0]?.disposed).toBe(false)
    harness.emit('session/event', main.session, { type: 'step/end', data: { turn: 1, step: 1 } })
    expect(harness.registrations[0]?.disposed).toBe(true)
    expect(activeRestrictions(main)).toEqual([])
    stop()
  })

  it('executes an active main full-access bash call through the revalidated Git Bash path', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const tool = harness.registered[0] as unknown as { execute: (args: unknown, exec: unknown) => Promise<Record<string, unknown>> }
    const out = { readFrom: () => ({ text: 'hello\n', nextOffset: 6, lossy: false }) }
    harness.spawn.mockReturnValueOnce({
      done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: { stdout: out, stderr: out },
      waitForExit: async () => true,
    } as never)
    const result = await tool.execute({ command: 'echo hello', description: 'Say hello' }, runContext(main.agent))
    expect(detection.revalidate).toHaveBeenCalledWith(BASH_PATH, expect.any(AbortSignal))
    expect(harness.spawn).toHaveBeenCalledTimes(1)
    expect(harness.spawn.mock.calls[0][0].argv.slice(-3)).toEqual([BASH_PATH, '-c', 'echo hello'])
    expect(result).toMatchObject({ kind: 'foreground', exitCode: 0, stdout: { text: 'hello\n' } })
    stop()
  })

  it('rejects a stale bash call for a non-main Agent without revalidating or spawning', async () => {
    const main = createFakeAgent()
    const child = createFakeAgent({ id: 'child', mode: 'danger-full-access', main: false })
    const harness = createHarness([main, child])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    const tool = harness.registered[0] as unknown as { execute: (args: unknown, exec: unknown) => Promise<unknown> }
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext(child.agent))).rejects.toThrow('only to the main agent')
    expect(detection.revalidate).not.toHaveBeenCalled()
    expect(harness.spawn).not.toHaveBeenCalled()
    stop()
  })

  it('reports full access from the resolved Session policy', async () => {
    const main = createFakeAgent()
    const harness = createHarness([main])
    const detection = createDetector()
    const { config } = createConfig()
    const stop = installGitBashTakeover(harness.ctx as never, config, { detector: detection.detector, platform: 'win32' })
    await flush()
    expect(isFullAccess(harness.ctx as never, main.agent as never)).toBe(true)
    stop()
  })
})
