import { fileURLToPath } from 'node:url'
import { TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { CollectedOutput, ShellRunResult } from '@deepseek-ai/dsh-shell'
import type { DshEnvironment, SubprocessHandle, SubprocessOutcome, SubprocessOutputReader, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { deadline, timeoutOf } from '@deepseek-ai/dsh-timeout'

export const GIT_BASH_DEFAULT_TIMEOUT_MS = 120_000
export const GIT_BASH_MAX_TIMEOUT_MS = 600_000
export const GIT_BASH_MAX_OUTPUT_BYTES = 64_000
export const GIT_BASH_MAX_SPILL_BYTES = 64 * 1024 * 1024
export const GIT_BASH_GRACE_MS = 3_000

export const GIT_BASH_ENV_OVERRIDES = {
  NO_COLOR: '1',
  TERM: 'dumb',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
} as const

export interface GitBashForegroundResult extends Omit<ShellRunResult, 'signal' | 'sandbox'> {
  kind: 'foreground'
  cwd: string
  signal: string | null
  stopped?: string
}

export interface GitBashRunRequest {
  bashPath: string
  command: string
  description?: string
  workdir: string
  timeoutMs: number
  signal: AbortSignal
  dshEnv: DshEnvironment
  windowsEnv?: Readonly<Record<string, string>>
  maxOutputBytes?: number
  maxSpillBytes?: number
  graceMs?: number
}

type GitBashSubprocess = Pick<SubprocessRuntime, 'spawn'>

export function gitBashAborted(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

function finalOutput(reader: SubprocessOutputReader | undefined): CollectedOutput {
  if (reader === undefined) return { text: '', truncated: false }
  const read = reader.readFrom(0)
  return {
    text: read.text,
    truncated: read.lossy,
    ...read.spillPath === undefined ? {} : { spillPath: read.spillPath },
  }
}

export function spawnGitBash(subprocess: GitBashSubprocess, request: GitBashRunRequest): SubprocessHandle {
  if (request.signal.aborted) throw gitBashAborted()
  const maxOutputBytes = request.maxOutputBytes ?? GIT_BASH_MAX_OUTPUT_BYTES
  const maxSpillBytes = request.maxSpillBytes ?? GIT_BASH_MAX_SPILL_BYTES
  const graceMs = request.graceMs ?? GIT_BASH_GRACE_MS
  const argv = [request.bashPath, '-c', request.command]
  // 注册表变量会补回 subprocess 清洗掉的敏感名字；固定覆盖和本次 DSH 事实始终最后覆盖
  const env: NodeJS.ProcessEnv = { ...request.windowsEnv, ...GIT_BASH_ENV_OVERRIDES, ...request.dshEnv }
  if (process.platform === 'win32') {
    argv.unshift(process.execPath, fileURLToPath(new URL('./git-bash-launcher.js', import.meta.url)))
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1'
  }
  return subprocess.spawn({
    argv,
    cwd: request.workdir,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: maxOutputBytes, spill: { maxBytes: maxSpillBytes } },
      stderr: { maxBytes: maxOutputBytes, spill: { maxBytes: maxSpillBytes } },
    },
    graceMs,
    signal: request.signal,
    env,
  })
}

export async function waitForGitBash(handle: SubprocessHandle, signal: AbortSignal): Promise<SubprocessOutcome> {
  let outcome: SubprocessOutcome | undefined
  try {
    outcome = await handle.done
  } finally {
    // 命令退出后 Gradle 等守护进程可能继续运行，只有取消、超时或等待失败时才等整棵进程树退出
    if (signal.aborted || outcome === undefined) await handle.waitForExit()
  }
  if (process.platform === 'win32' && outcome.exitCode === 256) {
    throw new Error(handle.collected.stderr?.readFrom(0).text.trim() || 'Git Bash launcher failed')
  }
  return outcome
}

export function gitBashForegroundResult(
  request: Pick<GitBashRunRequest, 'workdir' | 'timeoutMs'>,
  handle: SubprocessHandle | undefined,
  outcome: SubprocessOutcome | undefined,
  timedOut: boolean,
  aborted: boolean,
): GitBashForegroundResult {
  return {
    kind: 'foreground',
    cwd: request.workdir,
    exitCode: outcome?.exitCode ?? null,
    signal: outcome?.signal ?? null,
    timedOut,
    aborted,
    timeoutMs: request.timeoutMs,
    stdout: finalOutput(handle?.collected.stdout),
    stderr: finalOutput(handle?.collected.stderr),
  }
}

export async function runGitBashForeground(subprocess: GitBashSubprocess, request: GitBashRunRequest): Promise<GitBashForegroundResult> {
  if (request.signal.aborted) throw gitBashAborted()
  const d = deadline(request.signal, request.timeoutMs, 'GIT_BASH_TIMEOUT')
  try {
    const handle = spawnGitBash(subprocess, { ...request, signal: d.signal })
    let outcome: SubprocessOutcome | undefined
    try {
      outcome = await waitForGitBash(handle, d.signal)
    } catch (error) {
      if (!d.signal.aborted) throw error
    }
    const timedOut = timeoutOf(d.signal, 'GIT_BASH_TIMEOUT') !== undefined
    return gitBashForegroundResult(request, handle, outcome, timedOut, !timedOut && d.signal.aborted)
  } catch (error) {
    if (request.signal.aborted) throw gitBashAborted()
    throw error
  } finally {
    d[Symbol.dispose]()
  }
}
