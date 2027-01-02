import { win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, TerminalCallView, ToolDefinition, ToolExecutionToken, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import type { JobRegistry } from '@deepseek-ai/dsh-jobs'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import type { CollectedOutput } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { runGitBashJob, type GitBashResult } from './git-bash-jobs.ts'
import { GIT_BASH_DEFAULT_TIMEOUT_MS, GIT_BASH_MAX_TIMEOUT_MS, gitBashAborted, runGitBashForeground } from './git-bash-process.ts'

const BACKGROUND_UNAVAILABLE = 'background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs'

export interface GitBashToolArgs {
  command: string
  description?: string
  timeoutMs?: number
  workdir?: string
  sandbox_permissions?: string
  justification?: string
  run_in_background?: boolean
}

function streamText(output: CollectedOutput): string {
  if (!output.truncated) return output.text
  const notice = `[output truncated; full output: ${output.spillPath ?? '(unavailable)'}]`
  return output.text.length === 0 ? notice : `${output.text}\n${notice}`
}

export function renderGitBashResult(result: GitBashResult): string {
  if (result.kind === 'background') return `started background job ${result.jobId}`
  if (result.kind === 'promoted') {
    const separator = result.output && !result.output.endsWith('\n') ? '\n' : ''
    return `${result.output}${separator}[still running after ${result.timeoutMs}ms; moved to background job ${result.jobId}]`
  }
  const out = streamText(result.stdout)
  const err = streamText(result.stderr)
  let body = out
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'
  const markers: string[] = []
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`)
  if (result.stopped !== undefined) markers.push(`[stopped: ${result.stopped}]`)
  if (result.signal !== null) {
    markers.push(`[killed by signal: ${result.signal}]`)
  } else if (result.exitCode !== null && result.exitCode !== 0) {
    markers.push(`[exit code: ${result.exitCode}]`)
  }
  if (markers.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

export function resolveGitBashWorkdir(modelWorkdir: string | undefined, sessionCwd: string): string {
  if (modelWorkdir === undefined) return sessionCwd
  if (!win32.isAbsolute(modelWorkdir)) return `${sessionCwd}${win32.sep}${modelWorkdir}`
  return modelWorkdir
}

function validateGitBashArgs(args: GitBashToolArgs): void {
  if (args.command.trim().length === 0) {
    throw new ToolArgsError(['invalid command: expected a non-empty string'])
  }
  if (args.description?.trim().length === 0) {
    throw new ToolArgsError(['invalid description: expected a non-empty string'])
  }
  if (args.timeoutMs !== undefined && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new ToolArgsError([`invalid timeoutMs: expected a positive number, got ${JSON.stringify(args.timeoutMs)}`])
  }
  if (args.sandbox_permissions !== undefined || args.justification !== undefined) {
    throw new ToolArgsError(['sandbox_permissions and justification are not available for Git Bash'])
  }
  if (args.run_in_background !== undefined && typeof args.run_in_background !== 'boolean') {
    throw new ToolArgsError(['invalid run_in_background: expected a boolean'])
  }
}

function gitBashDescription(): string {
  return 'Execute a command with Git Bash on Windows (`bash -c`) and return its stdout/stderr. '
    + 'This is Git Bash, not PowerShell: commands use Bash syntax and POSIX-style paths. '
    + 'Each call runs in a fresh shell; pass `workdir` instead of using `cd`. `workdir` accepts a Windows path. '
    + 'Managed `$DSH_*` variables expose current harness environment facts. '
    + 'Long output is truncated to its tail; the full output is saved to a file whose path is reported when available. '
    + 'Provide `description` before `command` in the arguments. '
    + 'Check the [exit code: N] marker on every result; investigate failures before moving on.'
}

function presentGitBashCall(args: GitBashToolArgs): GenericCallView | TerminalCallView {
  if (args.run_in_background === true) {
    return {
      card: 'generic', title: args.command, kind: 'execute', rawInput: args.command,
      ...args.description === undefined ? {} : { content: [{ type: 'text' as const, text: args.description }] },
    }
  }
  return {
    card: 'terminal',
    title: args.command,
    ...args.description === undefined ? {} : { description: args.description },
    ...args.workdir === undefined ? {} : { cwd: args.workdir },
  }
}

function presentGitBashResult(args: GitBashToolArgs, result: ToolResult): ToolResultView | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  // 回放的 ToolResult 只有文本和 cwd，不保证保留结构化 value
  const kind = (result as ToolResult & { value?: GitBashResult }).value?.kind
  const detached = kind === undefined
    ? (args.run_in_background === true && /^started background job \S+$/.test(block.text))
      || /(?:^|\n)\[still running after [\d.e+-]+ms; moved to background job \S+\]$/.test(block.text)
    : kind === 'background' || kind === 'promoted'
  if (result.isError || detached) {
    return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${block.text.replace(/\n+$/, '')}\n\`\`\`` }] }
  }
  const { body, ...exit } = parseExitStatus(block.text)
  return { card: 'terminal', output: body, ...exit }
}

export interface CreateGitBashToolOptions {
  resolveBashPath(agent: Agent, signal: AbortSignal): Promise<string>
  checkAccess?(agent: Agent): void
  getJobs?(agent: Agent): JobRegistry | undefined
  readWindowsEnvironment?(signal: AbortSignal, cacheKey?: ToolExecutionToken): Promise<Readonly<Record<string, string>> | undefined>
  programDeadlineMap?: ReadonlyMap<ToolExecutionToken, number>
}

export function createGitBashTool(ctx: Context, options: CreateGitBashToolOptions): ToolDefinition {
  const background = options.getJobs !== undefined
  const streamSchema = {
    type: 'object',
    additionalProperties: false,
    required: true,
    properties: {
      text: { type: 'string', required: true },
      truncated: { type: 'boolean', required: true },
      spillPath: { type: 'string' },
    },
  } as const
  const tool = defineTool({
    name: 'bash',
    description: gitBashDescription(),
    parameters: {
      description: {
        type: 'string',
        description: 'Clear, concise description of what this command does in active voice, 5-10 words (shown in the UI).',
      },
      command: { type: 'string', required: true, description: 'The Bash command to execute in Git Bash on Windows.' },
      timeoutMs: {
        type: 'number',
        description: background
          ? 'Timeout in milliseconds (default 120000, maximum 600000). On expiry or shortly before the enclosing run_code deadline, the command moves to the background as a job.'
          : 'Timeout in milliseconds. The default is 120000 and the maximum is 600000; expiry kills the command and reports timedOut.',
      },
      workdir: { type: 'string', description: 'Working directory for this command, as a Windows path. Defaults to the session workspace; a relative path is resolved against it.' },
      ...background ? {
        run_in_background: {
          type: 'boolean' as const,
          description: 'Return a job id immediately without a timeout. Read with job_output or stop with job_kill.',
        },
      } : {},
    },
    output: {
      schema: {
        oneOf: [
          {
            type: 'object', additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'background' },
              jobId: { type: 'string', required: true },
              cwd: { type: 'string', required: true },
            },
          },
          {
            type: 'object', additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'promoted' },
              cwd: { type: 'string', required: true },
              jobId: { type: 'string', required: true },
              timeoutMs: { type: 'number', required: true },
              output: { type: 'string', required: true },
            },
          },
          {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string', required: true, const: 'foreground' },
              cwd: { type: 'string', required: true },
              exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
              signal: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
              timedOut: { type: 'boolean', required: true },
              aborted: { type: 'boolean', required: true },
              timeoutMs: { type: 'number', required: true },
              stopped: { type: 'string' },
              stdout: streamSchema,
              stderr: streamSchema,
            },
          },
        ],
      },
      render: (_args, value): ContentBlock[] => [{ type: 'text', text: renderGitBashResult(value) }],
      presentationMeta: (_args, value) => ({ cwd: value.cwd }),
    },
    async execute(args: GitBashToolArgs, exec) {
      validateGitBashArgs(args)
      if (exec.agent === undefined) throw new ToolContextUnavailableError('bash requires a calling agent')
      const agent = exec.agent
      if (exec.signal.aborted) throw gitBashAborted()
      if (args.run_in_background && !options.getJobs?.(agent)) throw new ToolContextUnavailableError(BACKGROUND_UNAVAILABLE)
      const sessionCwd = await ctx.workingDirectory.ensure(agent, exec.signal)
      const workdir = resolveGitBashWorkdir(args.workdir, sessionCwd)
      const timeoutMs = Math.min(args.timeoutMs ?? GIT_BASH_DEFAULT_TIMEOUT_MS, GIT_BASH_MAX_TIMEOUT_MS)
      // 后台任务发布前完成预检；前台任务的等待时间包含异步路径检查
      const preparedPath = args.run_in_background ? await options.resolveBashPath(agent, exec.signal) : undefined
      if (exec.signal.aborted) throw gitBashAborted()
      options.checkAccess?.(agent)
      const jobs = options.getJobs?.(agent)
      if (args.run_in_background && !jobs) throw new ToolContextUnavailableError(BACKGROUND_UNAVAILABLE)
      const windowsEnv = exec.parent === undefined
        ? await options.readWindowsEnvironment?.(exec.signal)
        : await options.readWindowsEnvironment?.(exec.signal, exec.parent.token)
      if (exec.signal.aborted) throw gitBashAborted()
      const request = { command: args.command, description: args.description, workdir, timeoutMs, dshEnv: ctx.shellEnv.collect(exec), windowsEnv }
      if (jobs) {
        const deadline = exec.parent && options.programDeadlineMap?.get(exec.parent.token)
        if (deadline !== undefined && !args.run_in_background) {
          // 预留返回任务编号和已读输出的时间，短程序最多留出剩余时间的五分之一
          const remaining = deadline - performance.now()
          const waitMs = Math.floor(remaining - Math.min(2000, remaining / 5))
          request.timeoutMs = Math.min(timeoutMs, Math.max(1, waitMs))
        }
        const job = await runGitBashJob(ctx, jobs, exec, preparedPath === undefined
          ? { ...request, background: false, resolveBashPath: signal => options.resolveBashPath(agent, signal) }
          : { ...request, background: true, bashPath: preparedPath })
        if (job !== undefined) return job
      }
      const bashPath = preparedPath ?? await options.resolveBashPath(agent, exec.signal)
      const result = await runGitBashForeground(ctx.subprocess, { ...request, bashPath, signal: exec.signal })
      if (result.aborted) throw gitBashAborted()
      return result
    },
    presentCall: presentGitBashCall,
    presentResult: presentGitBashResult,
  })
  return { ...tool, parameters: { ...tool.parameters, required: ['description', 'command'] } }
}
