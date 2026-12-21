import { win32 as path } from 'node:path'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'

export interface GitBashSubprocess {
  resolveExecutable(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string>
  spawn(spec: SubprocessSpawnSpec): SubprocessHandle
}

export interface GitBashDetectorOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

const DEFAULT_VERSION_TIMEOUT_MS = 3_000
const VERSION_GRACE_MS = 1_000

function normalizedForComparison(candidate: string): string {
  return path.normalize(candidate).replaceAll('/', '\\').toLowerCase()
}

function isBashExecutable(candidate: string): boolean {
  return path.basename(candidate).toLowerCase() === 'bash.exe'
}

/** System32 的 bash.exe 是 WSL 启动器，不是 Git for Windows 的 Bash。 */
export function isWindowsSystemBash(candidate: string): boolean {
  if (!isBashExecutable(candidate)) return false
  const normalized = path.normalize(candidate).replaceAll('/', '\\').toLowerCase()
  if (normalized.includes('\\windowsapps\\')) return true
  const directoryName = path.basename(path.dirname(normalized))
  return directoryName === 'system32' || directoryName === 'syswow64' || directoryName === 'sysnative'
}

/** 从 git.exe 的安装目录逐级向上找 Git 安装根的 bash.exe。 */
export function gitBashCandidatesFromGitExecutable(gitExecutable: string): string[] {
  const candidates: string[] = []
  let directory = path.dirname(gitExecutable)
  while (true) {
    candidates.push(path.join(directory, 'bin', 'bash.exe'))
    candidates.push(path.join(directory, 'usr', 'bin', 'bash.exe'))
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return [...new Set(candidates.filter(candidate => !isWindowsSystemBash(candidate)))]
}

function environmentValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const matchedKey = Object.keys(env).find(key => key.toLowerCase() === name.toLowerCase())
  const value = matchedKey === undefined ? undefined : env[matchedKey]
  return value === undefined || value.trim() === '' ? undefined : value
}

export function defaultGitBashCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const programFiles = environmentValue(env, 'ProgramFiles')
  const programW6432 = environmentValue(env, 'ProgramW6432')
  const programFilesX86 = environmentValue(env, 'ProgramFiles(x86)')
  const localAppData = environmentValue(env, 'LOCALAPPDATA')
  const roots = [
    programFiles === undefined ? undefined : path.join(programFiles, 'Git'),
    programW6432 === undefined ? undefined : path.join(programW6432, 'Git'),
    programFilesX86 === undefined ? undefined : path.join(programFilesX86, 'Git'),
    localAppData === undefined ? undefined : path.join(localAppData, 'Programs', 'Git'),
    'C:\\Program Files\\Git',
  ]
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const root of roots) {
    if (root === undefined) continue
    for (const candidate of [path.join(root, 'bin', 'bash.exe'), path.join(root, 'usr', 'bin', 'bash.exe')]) {
      if (isWindowsSystemBash(candidate)) continue
      const key = normalizedForComparison(candidate)
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push(candidate)
    }
  }
  return candidates
}

export function isGitBashVersionOutput(output: string): boolean {
  return /GNU bash,\s*version/i.test(output) && /(?:cygwin|msys)/i.test(output)
}

async function readVersionOutput(
  subprocess: GitBashSubprocess,
  executable: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const spawnSignal = signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal])
  let handle: SubprocessHandle
  try {
    handle = subprocess.spawn({
      argv: [executable, '--version'],
      cwd: process.cwd(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 16_384 },
        stderr: { maxBytes: 16_384 },
      },
      graceMs: VERSION_GRACE_MS,
      signal: spawnSignal,
    })
  } catch {
    return undefined
  }
  try {
    await handle.done
  } catch {
    return undefined
  }
  const stdout = handle.collected.stdout?.readFrom(0).text ?? ''
  const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
  return `${stdout}\n${stderr}`
}

async function validateGitBashCandidate(
  subprocess: GitBashSubprocess,
  candidate: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (!path.isAbsolute(candidate) || !isBashExecutable(candidate) || isWindowsSystemBash(candidate)) return undefined
  let resolved: string
  try {
    resolved = await subprocess.resolveExecutable(candidate, undefined, signal)
  } catch {
    return undefined
  }
  if (!path.isAbsolute(resolved) || !isBashExecutable(resolved) || isWindowsSystemBash(resolved)) return undefined
  const output = await readVersionOutput(subprocess, resolved, timeoutMs, signal)
  return output !== undefined && isGitBashVersionOutput(output) ? resolved : undefined
}

export interface DetectGitBashRequest extends GitBashDetectorOptions {
  subprocess: GitBashSubprocess
  explicitPath?: string
  signal?: AbortSignal
}

export async function detectGitBash(request: DetectGitBashRequest): Promise<string | undefined> {
  if ((request.platform ?? process.platform) !== 'win32') return undefined
  const timeoutMs = request.timeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS
  const explicitPath = request.explicitPath?.trim() ?? ''
  if (explicitPath !== '') {
    if (!path.isAbsolute(explicitPath)) return undefined
    return validateGitBashCandidate(request.subprocess, explicitPath, timeoutMs, request.signal)
  }

  let gitExecutable: string | undefined
  try {
    gitExecutable = await request.subprocess.resolveExecutable('git', undefined, request.signal)
  } catch {
    gitExecutable = undefined
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  for (const candidate of [
    ...gitExecutable === undefined ? [] : gitBashCandidatesFromGitExecutable(gitExecutable),
    ...defaultGitBashCandidates(request.env ?? process.env),
  ]) {
    const key = normalizedForComparison(candidate)
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push(candidate)
  }
  for (const candidate of candidates) {
    request.signal?.throwIfAborted()
    const found = await validateGitBashCandidate(request.subprocess, candidate, timeoutMs, request.signal)
    if (found !== undefined) return found
  }
  return undefined
}

export class GitBashDetector {
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly timeoutMs: number
  private cached?: { key: string; path: string }
  private pending?: { key: string; version: number; promise: Promise<string | undefined> }
  private version = 0

  constructor(private readonly subprocess: GitBashSubprocess, options: GitBashDetectorOptions = {}) {
    this.platform = options.platform ?? process.platform
    this.env = options.env ?? process.env
    this.timeoutMs = options.timeoutMs ?? DEFAULT_VERSION_TIMEOUT_MS
  }

  invalidate(): void {
    this.version += 1
    this.cached = undefined
    this.pending = undefined
  }

  async detect(enabled: boolean, explicitPath: string | undefined, signal?: AbortSignal): Promise<string | undefined> {
    if (this.platform !== 'win32' || !enabled) {
      this.invalidate()
      return undefined
    }
    const configuredPath = explicitPath?.trim() ?? ''
    const key = configuredPath === '' ? 'auto' : `explicit:${normalizedForComparison(configuredPath)}`
    if (this.cached?.key === key) {
      const stillThere = await this.revalidate(this.cached.path, signal)
      if (stillThere !== undefined) {
        this.cached = { key, path: stillThere }
        return stillThere
      }
      this.cached = undefined
      return undefined
    }
    if (this.pending?.key === key && this.pending.version === this.version) return this.pending.promise
    if (this.cached !== undefined && this.cached.key !== key) this.cached = undefined
    if (this.pending !== undefined && (this.pending.key !== key || this.pending.version !== this.version)) {
      this.version += 1
      this.pending = undefined
    }
    const version = this.version
    const promise = detectGitBash({
      subprocess: this.subprocess,
      platform: this.platform,
      env: this.env,
      explicitPath: configuredPath,
      timeoutMs: this.timeoutMs,
      signal,
    }).then((found) => {
      if (version === this.version) {
        this.cached = found === undefined ? undefined : { key, path: found }
        this.pending = undefined
      }
      return found
    }, (error: unknown) => {
      if (version === this.version) this.pending = undefined
      throw error
    })
    this.pending = { key, version, promise }
    return promise
  }

  async revalidate(candidate: string, signal?: AbortSignal): Promise<string | undefined> {
    if (this.platform !== 'win32') return undefined
    try {
      const resolved = await this.subprocess.resolveExecutable(candidate, undefined, signal)
      if (!path.isAbsolute(resolved) || !isBashExecutable(resolved) || isWindowsSystemBash(resolved)) return undefined
      if (this.cached !== undefined && normalizedForComparison(this.cached.path) === normalizedForComparison(candidate)) {
        this.cached = { key: this.cached.key, path: resolved }
      }
      return resolved
    } catch {
      return undefined
    }
  }
}
