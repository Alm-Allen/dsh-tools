import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import type { JobHooks, JobRegistry, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { SubprocessHandle, SubprocessOutputReader, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { DshEnvironment } from '@deepseek-ai/dsh-shell'
import { createGitBashTool, renderGitBashResult, resolveGitBashWorkdir } from '../src/host/git-bash-tool.ts'
import {
  GIT_BASH_GRACE_MS,
  GIT_BASH_MAX_OUTPUT_BYTES,
  GIT_BASH_MAX_SPILL_BYTES,
  runGitBashForeground,
  type GitBashForegroundResult,
} from '../src/host/git-bash-process.ts'

interface StreamFixture {
  text?: string
  truncated?: boolean
  spillPath?: string
}

interface SpawnFixture {
  stdout?: StreamFixture
  stderr?: StreamFixture
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  resolveOnAbort?: boolean
}

function reader(stream: StreamFixture = {}): SubprocessOutputReader {
  return {
    readFrom: fromByte => ({
      text: Buffer.from(stream.text ?? '').subarray(fromByte).toString(),
      nextOffset: Buffer.byteLength(stream.text ?? ''),
      lossy: stream.truncated === true,
      ...stream.spillPath === undefined ? {} : { spillPath: stream.spillPath },
    }),
  }
}

function fakeSubprocess(fixture: SpawnFixture = {}) {
  let captured: SubprocessSpawnSpec | undefined
  const spawn = vi.fn((spec: SubprocessSpawnSpec) => {
    captured = spec
    let settle: (outcome: { exitCode: number | null; signal: NodeJS.Signals | null }) => void = () => undefined
    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => { settle = resolve })
    if (fixture.resolveOnAbort === true) {
      spec.signal?.addEventListener('abort', () => { settle({ exitCode: 1, signal: null }) }, { once: true })
    } else {
      queueMicrotask(() => { settle({ exitCode: fixture.exitCode ?? 0, signal: fixture.signal ?? null }) })
    }
    const handle = {
      done,
      collected: { stdout: reader(fixture.stdout), stderr: reader(fixture.stderr) },
      terminate: vi.fn(),
      waitForExit: vi.fn(async () => true),
    }
    return handle as unknown as SubprocessHandle
  })
  return { spawn, captured: () => captured }
}

const bashPath = 'C:\\App\\Git\\bin\\bash.exe'
const workdir = 'C:\\work\\demo'
const dshEnv = { DSH_SESSION_ID: 'session-1' } as DshEnvironment

function request(overrides: Partial<Parameters<typeof runGitBashForeground>[1]> = {}) {
  return {
    bashPath,
    command: 'printf hello',
    workdir,
    timeoutMs: 5_000,
    signal: new AbortController().signal,
    dshEnv,
    ...overrides,
  }
}

describe('Git Bash foreground runner', () => {
  it('spawns the absolute Git Bash with bash -c, Windows workdir, managed env, and bounded output', async () => {
    const subprocess = fakeSubprocess({ stdout: { text: 'hello\n' }, stderr: { text: 'warning\n' } })
    const result = await runGitBashForeground(subprocess, request())
    expect(subprocess.spawn).toHaveBeenCalledTimes(1)
    const spec = subprocess.captured()
    const argv = [bashPath, '-c', 'printf hello']
    if (process.platform === 'win32') argv.unshift(process.execPath, expect.stringMatching(/[\\/]git-bash-launcher[.]js$/))
    expect(spec?.argv).toEqual(argv)
    expect(spec?.cwd).toBe(workdir)
    expect(spec?.graceMs).toBe(GIT_BASH_GRACE_MS)
    expect(spec?.env).toMatchObject({
      NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', DSH_SESSION_ID: 'session-1',
    })
    expect(spec?.stdio.stdin).toBe('ignore')
    expect(spec?.stdio.stdout).toEqual({ maxBytes: GIT_BASH_MAX_OUTPUT_BYTES, spill: { maxBytes: GIT_BASH_MAX_SPILL_BYTES } })
    expect(spec?.stdio.stderr).toEqual({ maxBytes: GIT_BASH_MAX_OUTPUT_BYTES, spill: { maxBytes: GIT_BASH_MAX_SPILL_BYTES } })
    expect(result).toMatchObject({
      kind: 'foreground',
      cwd: workdir,
      exitCode: 0,
      signal: null,
      timedOut: false,
      aborted: false,
      timeoutMs: 5_000,
      stdout: { text: 'hello\n', truncated: false },
      stderr: { text: 'warning\n', truncated: false },
    })
  })

  it('accepts explicit Windows registry environment and keeps fixed overrides and DSH facts last', async () => {
    const subprocess = fakeSubprocess()
    await runGitBashForeground(subprocess, request({
      windowsEnv: { NPM_TOKEN: 'secret', NO_COLOR: '0', DSH_SESSION_ID: 'spoofed' },
    }))
    expect(subprocess.captured()?.env).toMatchObject({
      NPM_TOKEN: 'secret', NO_COLOR: '1', TERM: 'dumb', PAGER: 'cat', GIT_PAGER: 'cat', DSH_SESSION_ID: 'session-1',
    })
  })

  it('settles on the direct command exit without waiting for surviving managed descendants', async () => {
    const subprocess = fakeSubprocess()
    const result = await runGitBashForeground(subprocess, request())
    const handle = subprocess.spawn.mock.results[0].value as SubprocessHandle
    expect(result.exitCode).toBe(0)
    expect(handle.waitForExit).not.toHaveBeenCalled()
  })

  it('returns non-zero exits as a normal foreground result with truncated output spill metadata', async () => {
    const subprocess = fakeSubprocess({
      stdout: { text: 'tail', truncated: true, spillPath: 'C:\\tmp\\stdout.log' },
      stderr: { text: 'boom', truncated: true, spillPath: 'C:\\tmp\\stderr.log' },
      exitCode: 7,
    })
    const result = await runGitBashForeground(subprocess, request())
    expect(result.exitCode).toBe(7)
    expect(result.timedOut).toBe(false)
    expect(result.stdout).toEqual({ text: 'tail', truncated: true, spillPath: 'C:\\tmp\\stdout.log' })
    expect(result.stderr).toEqual({ text: 'boom', truncated: true, spillPath: 'C:\\tmp\\stderr.log' })
    const rendered = renderGitBashResult(result)
    expect(rendered).toContain('[output truncated; full output: C:\\tmp\\stdout.log]')
    expect(rendered).toContain('[stderr]\nboom\n[output truncated; full output: C:\\tmp\\stderr.log]')
    expect(rendered.endsWith('[exit code: 7]')).toBe(true)
  })

  it('classifies timeout as timedOut and aborts the managed subprocess signal', async () => {
    const subprocess = fakeSubprocess({ resolveOnAbort: true })
    const result = await runGitBashForeground(subprocess, request({ timeoutMs: 20 }))
    expect(result.timedOut).toBe(true)
    expect(result.aborted).toBe(false)
    expect(result.timeoutMs).toBe(20)
    expect(subprocess.captured()?.signal?.aborted).toBe(true)
    expect(renderGitBashResult(result)).toContain('[timed out after 20ms]')
  })

  it('classifies caller cancellation as aborted and rejects an already-aborted call before spawning', async () => {
    const subprocess = fakeSubprocess({ resolveOnAbort: true })
    const controller = new AbortController()
    const pending = runGitBashForeground(subprocess, request({ timeoutMs: 60_000, signal: controller.signal }))
    controller.abort()
    const result = await pending
    expect(result.aborted).toBe(true)
    expect(result.timedOut).toBe(false)
    expect(subprocess.captured()?.signal?.aborted).toBe(true)

    const neverSpawn = fakeSubprocess()
    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    await expect(runGitBashForeground(neverSpawn, request({ signal: alreadyAborted.signal }))).rejects.toMatchObject({ code: 'ABORTED' })
    expect(neverSpawn.spawn).not.toHaveBeenCalled()
  })
})

describe('Git Bash result rendering', () => {
  it('renders stdout, stderr, no-output, signal, and timeout markers like the built-in bash tool', () => {
    const base: GitBashForegroundResult = {
      kind: 'foreground', cwd: workdir, exitCode: 0, signal: null,
      timedOut: false, aborted: false, timeoutMs: 1_000,
      stdout: { text: 'out', truncated: false }, stderr: { text: 'err', truncated: false },
    }
    expect(renderGitBashResult(base)).toBe('out\n[stderr]\nerr')
    expect(renderGitBashResult({ ...base, stdout: { text: '', truncated: false }, stderr: { text: '', truncated: false } })).toBe('(no output)')
    expect(renderGitBashResult({ ...base, signal: 'SIGTERM', exitCode: null })).toBe('out\n[stderr]\nerr\n[killed by signal: SIGTERM]')
    expect(renderGitBashResult({ ...base, timedOut: true, exitCode: 1 })).toBe('out\n[stderr]\nerr\n[timed out after 1000ms]\n[exit code: 1]')
  })

  it('resolves relative workdir against the session directory and keeps absolute Windows paths', () => {
    expect(resolveGitBashWorkdir(undefined, workdir)).toBe(workdir)
    expect(resolveGitBashWorkdir('sub dir', workdir)).toBe('C:\\work\\demo\\sub dir')
    expect(resolveGitBashWorkdir('D:\\other\\dir', workdir)).toBe('D:\\other\\dir')
  })
})

function toolContext(fixture: SpawnFixture = {}) {
  const subprocess = fakeSubprocess(fixture)
  const ensure = vi.fn(async () => workdir)
  const collect = vi.fn(() => dshEnv)
  const ctx = {
    subprocess,
    workingDirectory: { ensure },
    shellEnv: { collect },
  }
  return { ctx: ctx as unknown as Context, subprocess, ensure, collect }
}

function runContext(agent: unknown = { id: 'main-session' }, signal = new AbortController().signal) {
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

describe('Git Bash bash tool definition', () => {
  it('exposes only description, command, timeoutMs, and workdir; it is a bash terminal card', () => {
    const { ctx } = toolContext()
    const tool = createGitBashTool(ctx, { resolveBashPath: async () => bashPath })
    expect(tool.name).toBe('bash')
    expect(tool.description).toContain('Git Bash on Windows')
    expect(tool.description).toContain('Bash syntax and POSIX-style paths')
    expect(tool.description).toContain('workdir')
    expect(tool.description).not.toMatch(/registry|cache/i)
    const parameters = tool.parameters as { required?: string[]; properties?: Record<string, unknown> }
    expect(parameters.required).toEqual(['description', 'command'])
    expect(Object.keys(parameters.properties ?? {}).sort()).toEqual(['command', 'description', 'timeoutMs', 'workdir'])
    expect(JSON.stringify(parameters)).not.toContain('run_in_background')
    expect(JSON.stringify(parameters)).not.toContain('sandbox_permissions')
    expect(JSON.stringify(parameters)).not.toContain('justification')
    expect(tool.presentCall?.({ command: 'pwd', description: 'Show directory' })).toMatchObject({ card: 'terminal', title: 'pwd' })
  })

  it('validates command, timeout, and rejects sandbox escalation or background parameters before spawn', async () => {
    const { ctx, subprocess, ensure } = toolContext()
    const tool = createGitBashTool(ctx, { resolveBashPath: async () => bashPath })
    await expect(tool.execute({ command: '   ', description: 'Blank' }, runContext())).rejects.toThrow('invalid command')
    await expect(tool.execute({ command: 'pwd', description: 'Show directory', timeoutMs: 0 }, runContext())).rejects.toThrow('invalid timeoutMs')
    await expect(tool.execute({ command: 'pwd', description: 'Show directory', sandbox_permissions: 'danger-full-access' }, runContext())).rejects.toThrow('sandbox_permissions')
    await expect(tool.execute({ command: 'pwd', description: 'Show directory', run_in_background: true }, runContext())).rejects.toMatchObject({
      name: 'ToolContextUnavailableError',
      message: 'background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs',
    })
    expect(ensure).not.toHaveBeenCalled()
    expect(subprocess.spawn).not.toHaveBeenCalled()
  })

  it('resolves workdir and shell env, caps the timeout, and returns a foreground result', async () => {
    const { ctx, subprocess, ensure, collect } = toolContext({ stdout: { text: 'ok\n' } })
    const resolveBashPath = vi.fn(async () => bashPath)
    const tool = createGitBashTool(ctx, { resolveBashPath })
    const result = await tool.execute({ command: 'pwd', description: 'Show directory', workdir: 'sub', timeoutMs: 999_999 }, runContext()) as unknown as GitBashForegroundResult
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(collect).toHaveBeenCalledTimes(1)
    expect(resolveBashPath).toHaveBeenCalledWith(expect.objectContaining({ id: 'main-session' }), expect.any(AbortSignal))
    expect(subprocess.captured()?.cwd).toBe('C:\\work\\demo\\sub')
    expect(result.timeoutMs).toBe(600_000)
    expect(result.stdout.text).toBe('ok\n')
  })

  it('loads the Windows registry environment for a direct Git Bash call', async () => {
    const { ctx, subprocess } = toolContext()
    const readWindowsEnvironment = vi.fn(async () => ({ NPM_TOKEN: 'secret', NO_COLOR: '0', DSH_SESSION_ID: 'spoofed' }))
    const tool = createGitBashTool(ctx, { resolveBashPath: async () => bashPath, readWindowsEnvironment })
    await tool.execute({ command: 'pwd', description: 'Show directory' }, runContext())
    expect(readWindowsEnvironment).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(subprocess.captured()?.env).toMatchObject({
      NPM_TOKEN: 'secret', NO_COLOR: '1', DSH_SESSION_ID: 'session-1',
    })
  })

  it('passes the enclosing run_code token to the Windows registry reader', async () => {
    const { ctx } = toolContext()
    const readWindowsEnvironment = vi.fn(async () => ({ NPM_TOKEN: 'secret' }))
    const tool = createGitBashTool(ctx, { resolveBashPath: async () => bashPath, readWindowsEnvironment })
    const nestedContext = (token: ToolExecutionToken) => ({
      ...(runContext() as unknown as Record<string, unknown>),
      parent: { token, host: undefined },
    }) as never
    const firstRunCode = Symbol('run-code-1') as ToolExecutionToken
    await tool.execute({ command: 'pwd', description: 'Show directory' }, nestedContext(firstRunCode))
    expect(readWindowsEnvironment).toHaveBeenCalledWith(expect.any(AbortSignal), firstRunCode)
    await tool.execute({ command: 'pwd', description: 'Show directory' }, runContext())
    expect(readWindowsEnvironment).toHaveBeenLastCalledWith(expect.any(AbortSignal))
  })

  it('does not spawn when the availability callback rejects a stale declaration', async () => {
    const { ctx, subprocess } = toolContext()
    const tool = createGitBashTool(ctx, { resolveBashPath: async () => { throw new Error('mode changed') } })
    await expect(tool.execute({ command: 'pwd', description: 'Show directory' }, runContext())).rejects.toThrow('mode changed')
    expect(subprocess.spawn).not.toHaveBeenCalled()
  })
})

function jobContext(fixture: SpawnFixture = {}, withAlphaJobs = false) {
  const { ctx, subprocess } = toolContext(fixture)
  const warn = vi.fn()
  const resolveBashPath = vi.fn(async (_agent: unknown, _signal: AbortSignal) => bashPath)
  let hooks: JobHooks
  const jobs = {
    start: vi.fn((spec: JobSpec) => {
      hooks = spec.run({ id: 'bash-1', append: vi.fn(), updateProgress: vi.fn() } as never)
      return 'bash-1'
    }),
    wait: vi.fn(async () => hooks.done),
    kill: vi.fn((_id, _owner, reason) => hooks.cancel(reason)),
    read: vi.fn(),
    remove: vi.fn(),
    ...(withAlphaJobs ? { detach: vi.fn() } : {}),
  }
  const tool = createGitBashTool({ ...ctx, logger: { warn } } as never, {
    resolveBashPath, getJobs: () => jobs as unknown as JobRegistry,
  })
  const run = (args = {}, signal?: AbortSignal) => tool.execute({ command: 'printf hello', description: 'Print greeting', ...args }, runContext(undefined, signal))
  return { tool, run, subprocess, jobs, hooks: () => hooks, warn, resolveBashPath }
}

describe('Git Bash jobs', () => {
  it('does not register or spawn on pre-cancellation or a failed background preflight', async () => {
    const { run, jobs, subprocess, resolveBashPath } = jobContext()
    await expect(run({ run_in_background: true }, AbortSignal.abort())).rejects.toMatchObject({ code: 'ABORTED' })
    expect(resolveBashPath).not.toHaveBeenCalled()
    resolveBashPath.mockRejectedValueOnce(new Error('access changed'))
    await expect(run({ run_in_background: true })).rejects.toThrow('access changed')
    expect(jobs.start).not.toHaveBeenCalled()
    expect(subprocess.spawn).not.toHaveBeenCalled()
  })

  it.each([true, false])('runs exactly once with the foreground deadline on admission refusal (background: %s)', async background => {
    const { run, jobs, subprocess, warn, resolveBashPath } = jobContext({ resolveOnAbort: true })
    jobs.start.mockImplementationOnce(() => { throw new Error('owner limit') })
    const result = await run({ run_in_background: background, timeoutMs: 20 })
    expect(result).toMatchObject({ kind: 'foreground', timedOut: true, aborted: false })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('owner limit'))
    expect(resolveBashPath).toHaveBeenCalledTimes(1)
    expect(subprocess.spawn).toHaveBeenCalledTimes(1)
    expect(jobs.wait).not.toHaveBeenCalled()
  })

  it('does not retry a rejected spawn and removes its unpublished foreground id', async () => {
    const { run, jobs, hooks, subprocess, warn } = jobContext()
    subprocess.spawn.mockImplementationOnce(() => { throw new Error('spawn failed') })
    await expect(run()).rejects.toThrow('spawn failed')
    await expect(hooks().done).resolves.toEqual({ status: 'failed', detail: 'spawn failed' })
    expect(jobs.remove).toHaveBeenCalledWith('bash-1', 'main-session')
    expect(subprocess.spawn).toHaveBeenCalledTimes(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it('stops preparation before publishing a process and returns empty timed-out streams', async () => {
    const { run, jobs, subprocess, resolveBashPath } = jobContext()
    resolveBashPath.mockImplementationOnce((_agent, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    jobs.wait.mockResolvedValueOnce({ status: 'running' } as never)
    const result = await run({ timeoutMs: 1 })
    expect(result).toMatchObject({
      kind: 'foreground', timedOut: true, aborted: false, exitCode: null, signal: null,
      stdout: { text: '', truncated: false }, stderr: { text: '', truncated: false },
    })
    expect(jobs.kill).toHaveBeenCalledWith('bash-1', 'main-session', 'timed out during preparation')
    expect(renderGitBashResult(result as unknown as GitBashForegroundResult)).toBe('(no output)\n[timed out after 1ms]')
    expect(jobs.remove).toHaveBeenCalledOnce()
    expect(subprocess.spawn).not.toHaveBeenCalled()
    expect(jobs.read).not.toHaveBeenCalled()
  })

  it('owns cancellation after publishing, drains the managed range, and exposes byte-offset streams', async () => {
    const { run, jobs, hooks, subprocess } = jobContext({ resolveOnAbort: true, stdout: { text: '中文' } })
    const caller = new AbortController()
    const result = await run({ run_in_background: true, timeoutMs: 1 }, caller.signal)
    expect(result).toEqual({ kind: 'background', jobId: 'bash-1', cwd: workdir })
    const spec = jobs.start.mock.calls[0][0]
    expect(spec).toMatchObject({ kind: 'bash', label: 'printf hello', description: 'Print greeting', owner: 'main-session', toolCall: { callId: 'call-1', rootCallId: 'call-1' } })
    expect(spec).not.toHaveProperty('attached')
    expect(spec.output?.map(source => source.channel)).toEqual(['stdout', 'stderr'])
    expect(spec.output?.[0].read(3)).toMatchObject({ text: '文', nextOffset: 6 })
    caller.abort()
    expect(subprocess.captured()?.signal?.aborted).toBe(false)
    expect(jobs.wait).not.toHaveBeenCalled()
    const handle = subprocess.spawn.mock.results[0].value as SubprocessHandle
    const drained = Promise.withResolvers<boolean>()
    const wait = vi.spyOn(handle, 'waitForExit').mockReturnValue(drained.promise)
    hooks().cancel('stop')
    hooks().cancel('stop again')
    await Promise.resolve()
    expect(handle.terminate).toHaveBeenCalledOnce()
    expect(wait).toHaveBeenCalledOnce()
    drained.resolve(true)
    await expect(hooks().done).resolves.toMatchObject({ status: 'killed' })
    expect(jobs.remove).not.toHaveBeenCalled()
  })

  it('settles a successful background job on the direct command exit', async () => {
    const { run, hooks, subprocess } = jobContext()
    const started = await run({ run_in_background: true })
    expect(started).toMatchObject({ kind: 'background', jobId: 'bash-1' })
    await expect(hooks().done).resolves.toMatchObject({ status: 'completed', exitCode: 0 })
    const handle = subprocess.spawn.mock.results[0].value as SubprocessHandle
    expect(handle.waitForExit).not.toHaveBeenCalled()
  })

  it('finishes an external stop instead of promoting a stopping foreground job', async () => {
    const { run, jobs, hooks } = jobContext({ resolveOnAbort: true })
    jobs.wait.mockImplementationOnce(async () => {
      await Promise.resolve()
      hooks().cancel('stopped by user')
      return { status: 'stopping' } as never
    })
    expect(await run({ timeoutMs: 1 })).toMatchObject({ kind: 'foreground', stopped: 'stopped by user', timedOut: false })
    expect(jobs.wait).toHaveBeenCalledTimes(2)
    expect(jobs.kill).not.toHaveBeenCalled()
    expect(jobs.read).not.toHaveBeenCalled()
    expect(jobs.remove).toHaveBeenCalledOnce()
  })

  it('seeds promoted output with one consuming read and the spill notice', async () => {
    const { run, hooks, jobs } = jobContext({ resolveOnAbort: true })
    jobs.wait.mockResolvedValueOnce({ status: 'running' } as never)
    jobs.read.mockReturnValueOnce({
      chunks: [{ channel: 'stdout', text: 'first' }, { channel: 'stderr', text: 'warning' }, { channel: 'stdout', text: ' line' }],
      lossy: true, job: { output: { spillPaths: ['one.log', 'two.log'] } },
    })
    expect(await run({ timeoutMs: 42 })).toEqual({
      kind: 'promoted', jobId: 'bash-1', cwd: workdir, timeoutMs: 42,
      output: 'first line\n[stderr]\nwarning\n[some output was dropped from memory; full output: one.log, two.log]',
    })
    expect(jobs.read).toHaveBeenCalledExactlyOnceWith('bash-1', 'main-session')
    expect(jobs.remove).not.toHaveBeenCalled()
    hooks().cancel()
    await hooks().done
  })

  it('leaves foreground jobs un-attached when the alpha registry exposes detach', async () => {
    const alpha = jobContext({}, true)
    await alpha.run()
    expect(alpha.jobs.start.mock.calls[0][0]).not.toHaveProperty('attached')
    expect(alpha.jobs.detach).not.toHaveBeenCalled()
    expect(alpha.jobs.remove).toHaveBeenCalledWith('bash-1', 'main-session')

    const alphaBackground = jobContext({}, true)
    await alphaBackground.run({ run_in_background: true })
    expect(alphaBackground.jobs.start.mock.calls[0][0]).not.toHaveProperty('attached')
    await alphaBackground.hooks().done

    const rc = jobContext()
    await rc.run()
    expect(rc.jobs.start.mock.calls[0][0]).not.toHaveProperty('attached')
  })

  it('keeps an alpha foreground job in the ordinary roster when its wait expires', async () => {
    const { run, jobs, hooks } = jobContext({ resolveOnAbort: true }, true)
    jobs.wait.mockResolvedValueOnce({ status: 'running' } as never)
    jobs.read.mockReturnValueOnce({
      chunks: [{ channel: 'stdout', text: 'partial' }], lossy: false,
      job: { output: { spillPaths: [] } },
    })
    expect(await run({ timeoutMs: 42 })).toMatchObject({ kind: 'promoted', jobId: 'bash-1', output: 'partial' })
    expect(jobs.start.mock.calls[0][0]).not.toHaveProperty('attached')
    expect(jobs.detach).not.toHaveBeenCalled()
    expect(jobs.remove).not.toHaveBeenCalled()
    hooks().cancel()
    await hooks().done
  })

  it('waits for a stopping alpha foreground job to settle and then removes it', async () => {
    const { run, jobs, hooks, resolveBashPath } = jobContext({}, true)
    resolveBashPath.mockImplementationOnce((_agent, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    jobs.wait
      .mockResolvedValueOnce({ status: 'running' } as never)
      .mockResolvedValueOnce({ status: 'stopping' } as never)
      .mockResolvedValueOnce({ status: 'completed' } as never)
    const result = await run({ timeoutMs: 1 })
    expect(result).toMatchObject({ kind: 'foreground', timedOut: true, aborted: false })
    expect(jobs.kill).toHaveBeenCalledWith('bash-1', 'main-session', 'timed out during preparation')
    expect(jobs.detach).not.toHaveBeenCalled()
    expect(jobs.remove).toHaveBeenCalledExactlyOnceWith('bash-1', 'main-session')
    await hooks().done
  })

  it('presents all three result shapes with cwd and replays detached results without an exit pill', () => {
    const { tool } = jobContext()
    const args = { command: 'pwd', description: 'Show directory' }
    const background = { ...args, run_in_background: true }
    expect(tool.parameters).toHaveProperty('properties.run_in_background.type', 'boolean')
    expect(JSON.stringify(tool.parameters)).not.toMatch(/sandbox_permissions|justification/)
    expect(tool.output?.schema).toMatchObject({ oneOf: ['background', 'promoted', 'foreground'].map(kind => ({
      additionalProperties: false, properties: { kind: { const: kind } },
    })) })
    expect(tool.presentCall?.(background)).toMatchObject({ card: 'generic', kind: 'execute', rawInput: 'pwd' })
    const first = { kind: 'background', jobId: 'bash-1', cwd: workdir }
    const promoted = { ...first, kind: 'promoted', timeoutMs: 25, output: 'partial' }
    const stopped = {
      kind: 'foreground', cwd: workdir, exitCode: 1, signal: null, stopped: 'stopped by user',
      timedOut: false, aborted: false, timeoutMs: 25, stdout: { text: 'partial', truncated: false }, stderr: { text: '', truncated: false },
    }
    for (const value of [first, promoted, stopped]) expect(tool.output?.presentationMeta?.(args, value)).toEqual({ cwd: workdir })
    const replay = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: false })
    const ack = 'started background job bash-1'
    const moved = 'partial\n[still running after 25ms; moved to background job bash-1]'
    expect(tool.output?.render(background, first)).toEqual(replay(ack).content)
    expect(tool.output?.render(args, promoted)).toEqual(replay(moved).content)
    expect(tool.presentResult?.(background, replay(ack))).toMatchObject({ card: 'generic' })
    expect(tool.presentResult?.(args, replay(moved))).toMatchObject({ card: 'generic' })
    expect(tool.presentResult?.(args, replay(ack))).toEqual({ card: 'terminal', output: ack, exitCode: 0 })
    const ordinary = { ...replay(moved), value: stopped }
    expect(tool.presentResult?.(args, ordinary)).toMatchObject({ card: 'terminal' })
    const text = 'partial\n[stopped: stopped by user]\n[exit code: 1]'
    expect(tool.output?.render(args, stopped)).toEqual(replay(text).content)
    expect(tool.presentResult?.(args, replay(text))).toEqual({ card: 'terminal', output: 'partial\n[stopped: stopped by user]', exitCode: 1 })
  })
})
