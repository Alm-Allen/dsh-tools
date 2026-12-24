import type { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome, JobOutputSource, JobRegistry, JobView } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SubprocessHandle, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { GIT_BASH_MAX_TIMEOUT_MS, gitBashAborted, gitBashForegroundResult, spawnGitBash, waitForGitBash } from './git-bash-process.ts'
import type { GitBashForegroundResult, GitBashRunRequest } from './git-bash-process.ts'

export type GitBashResult = GitBashForegroundResult
  | { kind: 'background'; jobId: string; cwd: string }
  | { kind: 'promoted'; jobId: string; cwd: string; timeoutMs: number; output: string }

type JobRequest = Omit<GitBashRunRequest, 'signal' | 'bashPath'> & (
  | { background: true; bashPath: string }
  | { background: false; resolveBashPath(signal: AbortSignal): Promise<string> }
)

type GitBashJobSpec = Parameters<JobRegistry['start']>[0] & { attached?: boolean; description?: string }
type AttachableJobRegistry = JobRegistry & { detach?(id: JobId, caller?: SessionId): void }

export async function runGitBashJob(
  ctx: Context, jobs: JobRegistry, exec: ToolExecution, request: JobRequest,
): Promise<GitBashResult | undefined> {
  if (exec.agent === undefined) throw new Error('bash requires a calling agent')
  if (exec.signal.aborted) throw gitBashAborted()
  const owner = exec.agent.id
  const { workdir: cwd, timeoutMs } = request
  let handle: SubprocessHandle | undefined
  let outcome: SubprocessOutcome | undefined
  let failure: { error: unknown } | undefined
  let stopped: string | undefined
  // α.1 才有的 attached/detach 协议；旧版 rc 的注册表没有 detach，保持原有可见行为
  const attachableJobs = jobs as AttachableJobRegistry
  const supportsAttachedJobs = typeof attachableJobs.detach === 'function'
  const source = (channel: 'stdout' | 'stderr'): JobOutputSource => ({
    channel,
    read: fromByte => handle?.collected[channel]?.readFrom(fromByte) ?? { text: '', nextOffset: fromByte, lossy: false },
  })

  let jobId: JobId
  try {
    const spec: GitBashJobSpec = {
      kind: 'bash',
      label: request.command,
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(supportsAttachedJobs && !request.background ? { attached: true } : {}),
      owner,
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
      output: [source('stdout'), source('stderr')],
      run() {
        // 注册成功后由任务管理进程，调用方的信号只取消前台等待
        const controller = new AbortController()
        const { signal } = controller
        const done = (async (): Promise<JobOutcome> => {
          try {
            const bashPath = request.background ? request.bashPath : await request.resolveBashPath(signal)
            handle = spawnGitBash(ctx.subprocess, { ...request, bashPath, signal })
            outcome = await waitForGitBash(handle, signal)
            if (signal.aborted || outcome.signal !== null) {
              return { status: 'killed', detail: outcome.signal === null ? 'killed before exit' : `signal: ${outcome.signal}` }
            }
            const exitCode = outcome.exitCode ?? 0
            return { status: 'completed', exitCode, detail: `exit code: ${exitCode}` }
          } catch (error) {
            if (signal.aborted) return { status: 'killed' }
            failure = { error }
            return { status: 'failed', detail: error instanceof Error ? error.message : String(error) }
          }
        })()
        return {
          done,
          cancel(reason) {
            if (signal.aborted) return
            stopped = reason ?? 'cancelled'
            controller.abort(stopped)
            handle?.terminate()
          },
        }
      },
    }
    jobId = jobs.start(spec)
  } catch (error) {
    // 只有注册前被拒绝才可重试；启动失败由 done 报告，不能再执行一次命令
    ctx.logger.warn(`Git Bash 任务注册被拒绝，改用前台超时终止：${String(error)}`)
    return undefined
  }
  if (request.background) return { kind: 'background', jobId, cwd }

  const detach = (): void => { attachableJobs.detach?.(jobId, owner) }
  const remove = (): void => {
    try {
      jobs.remove(jobId, owner)
    } catch (error) {
      // 会话或服务释放时，注册表可能在前台等待恢复前就移除了已结算的任务
      if (!(error instanceof Error && 'code' in error && error.code === 'JOB_NOT_FOUND')) throw error
    }
  }
  const stop = async (reason: string): Promise<void> => {
    jobs.kill(jobId, owner, reason)
    // 原等待时间可能短于进程退出宽限期，保持等待直到结算，避免额外的完成通知
    let settled: JobView
    do {
      settled = await jobs.wait(jobId, GIT_BASH_MAX_TIMEOUT_MS, owner)
    } while ((settled.status === 'running' || settled.status === 'stopping') && !supportsAttachedJobs)
    if (settled.status === 'running' || settled.status === 'stopping') detach()
    else remove()
  }
  let view: JobView
  try {
    view = await jobs.wait(jobId, timeoutMs, owner, exec.signal)
    // 外部停止已发出时等它结算，不能再把停止中的命令交给模型作为后台任务
    while (view.status === 'stopping') view = await jobs.wait(jobId, GIT_BASH_MAX_TIMEOUT_MS, owner, exec.signal)
  } catch (error) {
    await stop('tool call aborted')
    if (exec.signal.aborted) throw gitBashAborted()
    throw error
  }
  if (view.status === 'running') {
    if (handle === undefined) {
      await stop('timed out during preparation')
      return gitBashForegroundResult(request, undefined, undefined, true, false)
    }
    // 超时晋升前必须先脱离 attached，否则不会进入后台名册和 job_list
    detach()
    // 只消费一次，后续 job_output 从相同游标续读
    const { chunks, lossy, job } = jobs.read(jobId, owner)
    let output = chunks.filter(chunk => chunk.channel !== 'stderr' && chunk.channel !== 'log').map(chunk => chunk.text).join('')
    const stderr = chunks.filter(chunk => chunk.channel === 'stderr').map(chunk => chunk.text).join('')
    if (stderr) {
      if (output && !output.endsWith('\n')) output += '\n'
      output += `[stderr]\n${stderr}`
    }
    if (lossy) {
      if (output && !output.endsWith('\n')) output += '\n'
      output += `[some output was dropped from memory; full output: ${job.output.spillPaths?.join(', ') || '(unavailable)'}]`
    }
    return { kind: 'promoted', jobId, cwd, timeoutMs, output }
  }
  remove()
  if (failure) throw failure.error
  const result = gitBashForegroundResult(request, handle, outcome, false, false)
  if (stopped !== undefined) result.stopped = stopped
  return result
}
