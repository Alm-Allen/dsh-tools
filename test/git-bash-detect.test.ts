import { describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import {
  GitBashDetector,
  defaultGitBashCandidates,
  detectGitBash,
  gitBashCandidatesFromGitExecutable,
  isGitBashVersionOutput,
  isWindowsSystemBash,
  type GitBashSubprocess,
} from '../src/host/git-bash-detect.ts'

function outputReader(text: string) {
  return { readFrom: () => ({ text, nextOffset: Buffer.byteLength(text), lossy: false }) }
}

function versionHandle(stdout: string): SubprocessHandle {
  return {
    done: Promise.resolve({ exitCode: 0, signal: null }),
    collected: { stdout: outputReader(stdout), stderr: outputReader('') },
  } as unknown as SubprocessHandle
}

const GIT_BASH_VERSION = 'GNU bash, version 5.3.15(2)-release (x86_64-pc-cygwin)\n'

describe('Git Bash candidate paths', () => {
  it('derives Git installation root candidates from git.exe and its case variants', () => {
    const fromCmd = gitBashCandidatesFromGitExecutable('C:\\App\\Git\\cmd\\git.EXE')
    expect(fromCmd).toContain('C:\\App\\Git\\bin\\bash.exe')
    expect(fromCmd).toContain('C:\\App\\Git\\usr\\bin\\bash.exe')
    const fromMingw = gitBashCandidatesFromGitExecutable('C:\\Program Files\\Git\\mingw64\\bin\\git.exe')
    expect(fromMingw).toContain('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(fromMingw).toContain('C:\\Program Files\\Git\\usr\\bin\\bash.exe')
    expect(fromMingw.some(candidate => candidate.toLowerCase().includes('system32'))).toBe(false)
  })

  it('checks common Git for Windows locations without ever using the WSL launcher', () => {
    const candidates = defaultGitBashCandidates({
      ProgramFiles: 'D:\\Apps',
      ProgramW6432: 'E:\\Apps',
      'ProgramFiles(x86)': 'F:\\Apps',
      LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
    })
    expect(candidates).toContain('D:\\Apps\\Git\\bin\\bash.exe')
    expect(candidates).toContain('D:\\Apps\\Git\\usr\\bin\\bash.exe')
    expect(candidates).toContain('E:\\Apps\\Git\\bin\\bash.exe')
    expect(candidates).toContain('F:\\Apps\\Git\\bin\\bash.exe')
    expect(candidates).toContain('C:\\Users\\demo\\AppData\\Local\\Programs\\Git\\bin\\bash.exe')
    expect(candidates.some(candidate => candidate.toLowerCase().includes('system32'))).toBe(false)
  })

  it('recognizes System32 and WindowsApps bash launchers as WSL, not Git Bash', () => {
    expect(isWindowsSystemBash('C:\\Windows\\System32\\bash.exe')).toBe(true)
    expect(isWindowsSystemBash('C:\\Windows\\SysWOW64\\bash.exe')).toBe(true)
    expect(isWindowsSystemBash('C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe')).toBe(true)
    expect(isWindowsSystemBash('C:\\App\\Git\\bin\\bash.exe')).toBe(false)
    expect(isWindowsSystemBash('C:\\App\\Git\\usr\\bin\\bash.exe')).toBe(false)
  })

  it('requires a GNU bash version string with a Git Bash cygwin or msys runtime', () => {
    expect(isGitBashVersionOutput(GIT_BASH_VERSION)).toBe(true)
    expect(isGitBashVersionOutput('GNU bash, version 5.2.15(1)-release (x86_64-pc-linux-gnu)')).toBe(false)
    expect(isGitBashVersionOutput('GNU bash, version 5.3.15(2)-release (x86_64-pc-msys)')).toBe(true)
    expect(isGitBashVersionOutput('PowerShell 7.4.0')).toBe(false)
  })
})

describe('Git Bash detection', () => {
  it('auto-detects from git.exe by validating the root bash.exe and its version', async () => {
    const candidate = 'C:\\App\\Git\\bin\\bash.exe'
    const resolveExecutable = vi.fn(async (command: string) => {
      if (command === 'git') return 'C:\\App\\Git\\cmd\\git.EXE'
      if (command.toLowerCase() === candidate.toLowerCase()) return candidate
      throw new Error('not found')
    })
    const spawn = vi.fn((spec: SubprocessSpawnSpec) => {
      expect(spec.argv).toEqual([candidate, '--version'])
      expect(spec.graceMs).toBeGreaterThan(0)
      return versionHandle(GIT_BASH_VERSION)
    })
    const found = await detectGitBash({ subprocess: { resolveExecutable, spawn } as GitBashSubprocess, platform: 'win32', env: {} })
    expect(found).toBe(candidate)
    expect(resolveExecutable).toHaveBeenCalledWith('git', undefined, undefined)
    expect(spawn).toHaveBeenCalledTimes(1)
  })

  it('rejects an explicit WSL launcher without falling back to auto-detection', async () => {
    const resolveExecutable = vi.fn(async () => 'C:\\Windows\\System32\\bash.exe')
    const spawn = vi.fn(() => versionHandle(GIT_BASH_VERSION))
    const found = await detectGitBash({
      subprocess: { resolveExecutable, spawn } as unknown as GitBashSubprocess,
      platform: 'win32',
      explicitPath: 'C:\\Windows\\System32\\bash.exe',
    })
    expect(found).toBeUndefined()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('does not accept a WSL bash version even when the explicit path is outside System32', async () => {
    const candidate = 'C:\\Tools\\bash.exe'
    const resolveExecutable = vi.fn(async () => candidate)
    const spawn = vi.fn(() => versionHandle('GNU bash, version 5.2.15(1)-release (x86_64-pc-linux-gnu)'))
    const found = await detectGitBash({
      subprocess: { resolveExecutable, spawn } as GitBashSubprocess,
      platform: 'win32',
      explicitPath: candidate,
    })
    expect(found).toBeUndefined()
    expect(resolveExecutable).toHaveBeenCalledWith(candidate, undefined, undefined)
  })

  it('rejects a bare bash name and non-Windows platforms as no-ops', async () => {
    const resolveExecutable = vi.fn(async () => 'C:\\App\\Git\\bin\\bash.exe')
    const spawn = vi.fn(() => versionHandle(GIT_BASH_VERSION))
    expect(await detectGitBash({ subprocess: { resolveExecutable, spawn } as GitBashSubprocess, platform: 'win32', explicitPath: 'bash' })).toBeUndefined()
    expect(await detectGitBash({ subprocess: { resolveExecutable, spawn } as GitBashSubprocess, platform: 'linux' })).toBeUndefined()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })

  it('caches a successful detection until invalidated', async () => {
    const candidate = 'C:\\App\\Git\\bin\\bash.exe'
    const resolveExecutable = vi.fn(async () => candidate)
    const spawn = vi.fn(() => versionHandle(GIT_BASH_VERSION))
    const detector = new GitBashDetector({ resolveExecutable, spawn } as GitBashSubprocess, { platform: 'win32', env: {} })
    expect(await detector.detect(true, candidate)).toBe(candidate)
    const resolutions = resolveExecutable.mock.calls.length
    const spawns = spawn.mock.calls.length
    expect(await detector.detect(true, candidate)).toBe(candidate)
    expect(resolveExecutable).toHaveBeenCalledTimes(resolutions + 1)
    expect(spawn).toHaveBeenCalledTimes(spawns)
    detector.invalidate()
    expect(await detector.detect(true, candidate)).toBe(candidate)
    expect(resolveExecutable).toHaveBeenCalledTimes(resolutions + 2)
  })

  it('does no work when the takeover switch is off or the platform is not Windows', async () => {
    const resolveExecutable = vi.fn(async () => 'C:\\App\\Git\\bin\\bash.exe')
    const spawn = vi.fn(() => versionHandle(GIT_BASH_VERSION))
    const detector = new GitBashDetector({ resolveExecutable, spawn } as GitBashSubprocess, { platform: 'win32', env: {} })
    expect(await detector.detect(false, 'C:\\App\\Git\\bin\\bash.exe')).toBeUndefined()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
    const linuxDetector = new GitBashDetector({ resolveExecutable, spawn } as GitBashSubprocess, { platform: 'linux', env: {} })
    expect(await linuxDetector.detect(true, '', new AbortController().signal)).toBeUndefined()
    expect(resolveExecutable).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
  })
})
