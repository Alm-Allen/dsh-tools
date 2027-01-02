import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobRegistry } from '@deepseek-ai/dsh-jobs'
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope'
import { RUN_CODE_NAME, ToolContextUnavailableError, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-working-directory'
import { useAdvisorGitBash } from './advisor/index.ts'
import { ADVISOR_SUBAGENT_PRESET } from './advisor/subagent.ts'
import { GitBashDetector } from './git-bash-detect.ts'
import { createGitBashTool } from './git-bash-tool.ts'
import { createWindowsEnvironmentCache, type WindowsEnvironmentCache } from './windows-env-cache.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'loader/volatile-update'(paths: readonly (readonly PropertyKey[])[]): void
  }
}

interface GitBashConfigValue<T> { get(): T }

export interface GitBashTakeoverConfig {
  gitBashShellTakeover?: GitBashConfigValue<boolean>
  gitBashPath?: GitBashConfigValue<string>
}

export interface GitBashDetectorLike {
  detect(enabled: boolean, explicitPath: string | undefined, signal?: AbortSignal): Promise<string | undefined>
  revalidate(candidate: string, signal?: AbortSignal): Promise<string | undefined>
  invalidate(): void
}

export interface GitBashTakeoverOptions {
  detector?: GitBashDetectorLike
  platform?: NodeJS.Platform
}

type RestrictionKind = 'none' | 'full' | 'restricted'

interface AgentRouting {
  agent: Agent
  applied: RestrictionKind
  background: boolean
  dispose?: () => void
}

interface AgentShape {
  session?: {
    header?: {
      origin?: unknown
      agentPreset?: unknown
      delegationDepth?: unknown
    }
  }
  options?: { readonly subagentDepth?: unknown }
}

/** 与顾问插件相同的判定；不能把侧对话或回退会话的 parentSession 当作委派关系。 */
export function isMainAgent(input: unknown): boolean {
  const agent = input as AgentShape | undefined
  if (agent?.session === undefined) return false
  const header = agent.session.header
  return header?.origin !== 'subagent' && header?.agentPreset !== ADVISOR_SUBAGENT_PRESET
    && (header?.delegationDepth ?? 0) === 0 && (agent.options?.subagentDepth ?? 0) === 0
}

function canUseGitBash(ctx: Context, agent: Agent): boolean {
  const header = agent.session.header
  const advisor = header.origin === 'subagent' && header.agentPreset === ADVISOR_SUBAGENT_PRESET
  return (isMainAgent(agent) || advisor) && isFullAccess(ctx, agent)
}

export function isFullAccess(ctx: Context, agent: Agent): boolean {
  try {
    return ctx.sandboxPolicy.resolve({ session: agent.session }).mode === 'danger-full-access'
  } catch {
    return false
  }
}

function readConfig<T>(value: GitBashConfigValue<T> | undefined, fallback: T): T {
  try {
    const resolved = value?.get()
    return resolved === undefined ? fallback : resolved
  } catch {
    return fallback
  }
}

export function installGitBashTakeover(
  ctx: Context,
  config: GitBashTakeoverConfig = {},
  options: GitBashTakeoverOptions = {},
): () => void {
  const detector: GitBashDetectorLike = options.detector ?? new GitBashDetector(ctx.subprocess, { platform: options.platform })
  const platform = options.platform ?? process.platform
  const routing = new Map<Agent, AgentRouting>()
  const lifetime = new AbortController()
  let disposed = false
  let registered: (() => void) | undefined
  let availablePath: string | undefined
  let cleanupPending = false
  let refreshVersion = 0
  let jobs: JobRegistry | undefined
  const programDeadlineMap = new Map<ToolExecutionToken, number>()
  let windowsEnvironmentCache: WindowsEnvironmentCache | undefined

  // run_code 的计时覆盖嵌套调用，同一时限下会先取消 Bash 并丢弃任务编号
  const disposeBudget = ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== RUN_CODE_NAME || !exec.agent || !routing.get(exec.agent)?.background) return next()
    const timeout = exec.agent.ctx.get('ptcRuntime')?.timeout
    if (!timeout) return next()
    const args = exec.arguments
    const timeoutMs = args && typeof args === 'object' && 'timeoutMs' in args ? args.timeoutMs : undefined
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) return next()
    const budget = Math.min(timeoutMs ?? timeout.defaultMs, timeout.maxMs)
    programDeadlineMap.set(exec.token, performance.now() + budget)
    try {
      return await next()
    } finally {
      programDeadlineMap.delete(exec.token)
    }
  })

  const getJobs = (agent: Agent): JobRegistry | undefined => {
    if (!jobs || disposed || !isMainAgent(agent)) return undefined
    // PTC 的 tools.get 只能看到 run_code，按原生任务控制器所在作用域判断，最终准入仍由 jobs.start 决定
    const chain = scopeChainOf(agent)
    for (const runtime of ctx[Context.components].values()) {
      if (runtime.name !== 'tool-jobs') continue
      for (const fiber of runtime.fibers) {
        if (!fiber.isReady) continue
        const scope = scopeOf(fiber.ctx)
        if (scope === undefined || chain.includes(scope)) return jobs
      }
    }
    return undefined
  }

  const warn = (message: string): void => {
    try { ctx.logger?.warn(message) } catch { /* 日志失败不能阻断接管或释放 */ }
  }
  const enabled = (): boolean => readConfig(config.gitBashShellTakeover, true)
  const configuredPath = (): string => readConfig(config.gitBashPath, '')

  const agentRegistry = (): { list?: () => readonly Agent[] } | undefined => {
    try { return ctx.get('agents') as { list?: () => readonly Agent[] } | undefined } catch { return undefined }
  }
  const isRunning = (agent: Agent): boolean => {
    try { return agent.status === 'running' } catch { return false }
  }
  const hasRunningAgent = (): boolean => {
    for (const state of routing.values()) if (isRunning(state.agent)) return true
    return false
  }
  const findAgent = (session: unknown): AgentRouting | undefined => {
    for (const state of routing.values()) {
      try { if (state.agent.session === session) return state } catch { /* 已释放的 Agent 不参与路由 */ }
    }
    return undefined
  }
  const disposeRestriction = (state: AgentRouting): void => {
    const release = state.dispose
    state.dispose = undefined
    state.applied = 'none'
    if (release === undefined) return
    try { release() } catch (error) { warn(`Git Bash 工具限制释放失败：${String(error)}`) }
  }
  const applyRestriction = (state: AgentRouting, target: RestrictionKind): void => {
    if (state.applied === target) return
    disposeRestriction(state)
    if (target === 'none') return
    try {
      if (target === 'full' && !isMainAgent(state.agent)) {
        state.dispose = useAdvisorGitBash(state.agent)
      } else {
        const deny = target === 'full' ? ['pwsh'] : ['bash']
        state.dispose = state.agent.ctx.tools.restrict({ deny })
      }
      state.applied = target
    } catch (error) {
      warn(`Git Bash 工具限制应用失败：${String(error)}`)
    }
  }
  const finishDeactivation = (): void => {
    cleanupPending = false
    windowsEnvironmentCache?.dispose()
    windowsEnvironmentCache = undefined
    for (const state of routing.values()) disposeRestriction(state)
    const release = registered
    registered = undefined
    if (release === undefined) return
    try { release() } catch (error) { warn(`Git Bash 工具注销失败：${String(error)}`) }
  }
  const requestDeactivation = (): void => {
    if (disposed) return
    availablePath = undefined
    cleanupPending = true
    if (!hasRunningAgent()) finishDeactivation()
  }
  const reconcile = (agent: Agent, boundary: boolean): void => {
    const state = routing.get(agent)
    if (state === undefined) return
    if (cleanupPending) {
      if (boundary) finishDeactivation()
      return
    }
    if (availablePath === undefined || registered === undefined) {
      if (state.applied !== 'none' && (boundary || !isRunning(agent))) applyRestriction(state, 'none')
      return
    }
    const target: RestrictionKind = canUseGitBash(ctx, agent) ? 'full' : 'restricted'
    if (!boundary && isRunning(agent)) return
    state.background = target === 'full' && getJobs(agent) !== undefined
    applyRestriction(state, target)
  }
  const addAgent = (agent: Agent): void => {
    if (!routing.has(agent)) routing.set(agent, { agent, applied: 'none', background: false })
    reconcile(agent, !isRunning(agent))
  }
  const activate = (found: string): void => {
    if (disposed) return
    cleanupPending = false
    availablePath = found
    if (registered !== undefined) {
      for (const state of routing.values()) reconcile(state.agent, false)
      return
    }
    windowsEnvironmentCache ??= createWindowsEnvironmentCache(ctx.subprocess)
    const readWindowsEnv = (signal: AbortSignal, token?: ToolExecutionToken) => windowsEnvironmentCache!.read(signal, token)
    const foreground = createGitBashTool(ctx, { resolveBashPath, checkAccess, readWindowsEnvironment: readWindowsEnv })
    const background = createGitBashTool(ctx, { resolveBashPath, checkAccess, getJobs, programDeadlineMap, readWindowsEnvironment: readWindowsEnv })
    // 每个 Agent 在步骤边界切换定义，避免另一会话重载服务时让已捕获的 PTC 绑定失效
    const toolFor = (scope?: object) => routing.get(scope as Agent)?.background ? background : foreground
    let release: () => void
    try {
      release = ctx.tools.include({
        get: (name, scope) => name === 'bash' ? toolFor(scope) : undefined,
        getAll: scope => [toolFor(scope)],
      })
    } catch (error) {
      windowsEnvironmentCache?.dispose()
      windowsEnvironmentCache = undefined
      availablePath = undefined
      warn(`Git Bash 接管已放弃：bash 工具注册失败或同名工具已存在：${String(error)}`)
      return
    }
    registered = release
    for (const state of routing.values()) reconcile(state.agent, false)
  }

  const checkAccess = (agent: Agent): string => {
    if (disposed || availablePath === undefined || registered === undefined) {
      throw new ToolContextUnavailableError('Git Bash is not available; use the built-in pwsh instead.')
    }
    if (!canUseGitBash(ctx, agent) || (!isMainAgent(agent) && routing.get(agent)?.applied !== 'full')) {
      throw new ToolContextUnavailableError('Git Bash is available only to the main agent or its advisor in danger-full-access mode; use pwsh instead.')
    }
    return availablePath
  }

  const resolveBashPath = async (agent: Agent, signal: AbortSignal): Promise<string> => {
    const candidate = checkAccess(agent)
    let resolved: string | undefined
    try {
      resolved = await detector.revalidate(candidate, signal)
    } catch (error) {
      if (signal.aborted) throw error
      resolved = undefined
    }
    signal.throwIfAborted()
    if (checkAccess(agent) !== candidate) {
      throw new ToolContextUnavailableError('Git Bash availability changed during this call; retry with the current shell tool.')
    }
    if (resolved === undefined) {
      detector.invalidate()
      requestDeactivation()
      throw new ToolContextUnavailableError('Git Bash is no longer available; the built-in pwsh will be restored after the current step.')
    }
    if (resolved !== candidate) availablePath = resolved
    return resolved
  }

  async function refresh(): Promise<void> {
    const version = ++refreshVersion
    const isEnabled = enabled()
    const explicitPath = configuredPath()
    let found: string | undefined
    try {
      found = await detector.detect(isEnabled, explicitPath, lifetime.signal)
    } catch (error) {
      if (disposed || version !== refreshVersion) return
      warn(`Git Bash 检测失败：${String(error)}`)
      found = undefined
    }
    if (disposed || version !== refreshVersion) return
    if (found === undefined) {
      if (isEnabled && platform === 'win32') warn('未找到可用的 Git Bash，继续使用内置 pwsh。')
      requestDeactivation()
      return
    }
    activate(found)
  }

  const refreshJobs = (): void => {
    for (const state of routing.values()) {
      if (state.applied === 'full' && !isRunning(state.agent)) state.background = getJobs(state.agent) !== undefined
    }
  }
  const disposeController = ctx.on('internal/status', fiber => {
    if (fiber.runtime?.name === 'tool-jobs') refreshJobs()
  })
  const jobFiber = ctx.inject(['jobs'], scope => {
    jobs = scope.jobs
    refreshJobs()
    return () => {
      jobs = undefined
      refreshJobs()
    }
  })
  const disposeCreated = ctx.on('agent/created', (payload) => {
    addAgent(payload.agent)
    return undefined
  })
  const disposeDisposed = ctx.on('agent/disposed', (payload) => {
    const state = routing.get(payload.agent)
    if (state !== undefined) {
      disposeRestriction(state)
      routing.delete(payload.agent)
    }
    if (cleanupPending && !hasRunningAgent()) finishDeactivation()
  })
  const disposeStatus = ctx.on('agent/status', (payload) => {
    if (payload.status !== 'idle') return
    if (cleanupPending) finishDeactivation()
    else reconcile(payload.agent, true)
  })
  const disposeSession = ctx.on('session/event', (session, event) => {
    const state = findAgent(session)
    if (state === undefined) return
    if (event.type === 'step/end') {
      if (cleanupPending) finishDeactivation()
      else reconcile(state.agent, true)
      return
    }
    if (event.type === 'sandbox/mode') {
      if (!cleanupPending) reconcile(state.agent, false)
    }
  })
  const disposeVolatile = ctx.on('loader/volatile-update', () => { void refresh() })

  for (const agent of agentRegistry()?.list?.() ?? []) addAgent(agent)
  void refresh()

  return () => {
    if (disposed) return
    disposed = true
    refreshVersion += 1
    lifetime.abort()
    disposeCreated()
    disposeDisposed()
    disposeStatus()
    disposeSession()
    disposeVolatile()
    disposeController()
    disposeBudget()
    programDeadlineMap.clear()
    windowsEnvironmentCache?.dispose()
    windowsEnvironmentCache = undefined
    void jobFiber.dispose()
    cleanupPending = false
    availablePath = undefined
    for (const state of routing.values()) disposeRestriction(state)
    routing.clear()
    const release = registered
    registered = undefined
    if (release !== undefined) {
      try { release() } catch (error) { warn(`Git Bash 工具注销失败：${String(error)}`) }
    }
  }
}
