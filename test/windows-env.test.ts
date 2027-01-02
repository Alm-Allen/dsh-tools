import { describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import {
  mergeWindowsEnvironmentRegistry,
  parseWindowsEnvironmentRegistryDump,
  readWindowsEnvironment,
} from '../src/host/windows-env.ts'

const SYSTEM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const USER_KEY = 'HKCU\\Environment'

function dump(lines: string[]): string {
  return ['HKEY_CURRENT_USER\\Environment', ...lines].join('\r\n')
}

function outputReader(text: string) {
  return { readFrom: () => ({ text, nextOffset: Buffer.byteLength(text), lossy: false }) }
}

function registryHandle(text: string, exitCode = 0): SubprocessHandle {
  return {
    done: Promise.resolve({ exitCode, signal: null }),
    collected: { stdout: outputReader(text), stderr: outputReader('') },
    waitForExit: vi.fn(async () => true),
  } as unknown as SubprocessHandle
}

describe('Windows registry environment', () => {
  it('parses only string values and keeps REG_EXPAND_SZ references for expansion', () => {
    const parsed = parseWindowsEnvironmentRegistryDump(dump([
      '    Path    REG_EXPAND_SZ    %SystemRoot%\\System32',
      '    Plain    REG_SZ    value',
      '    Number    REG_DWORD    0x10',
      '    (Default)    REG_SZ    ignored',
    ]))
    expect(parsed.get('Path')).toEqual({ data: '%SystemRoot%\\System32', expand: true })
    expect(parsed.get('Plain')).toEqual({ data: 'value', expand: false })
    expect(parsed.has('Number')).toBe(false)
    expect(parsed.size).toBe(2)
  })

  it('merges user over system, appends Path, and expands REG_EXPAND_SZ values', () => {
    const system = parseWindowsEnvironmentRegistryDump(dump([
      '    SystemRoot    REG_SZ    C:\\Windows',
      '    Path    REG_EXPAND_SZ    %SystemRoot%\\System32;C:\\Tools',
      '    Shared    REG_SZ    system',
      '    SystemOnly    REG_EXPAND_SZ    %SystemRoot%\\System32',
    ]))
    const user = parseWindowsEnvironmentRegistryDump(dump([
      '    UserProfile    REG_SZ    C:\\Users\\demo',
      '    Path    REG_EXPAND_SZ    %UserProfile%\\bin',
      '    Shared    REG_SZ    user',
      '    Unresolved    REG_EXPAND_SZ    %NOT_DEFINED%',
    ]))
    expect(mergeWindowsEnvironmentRegistry(system, user, {})).toEqual({
      SystemRoot: 'C:\\Windows',
      Path: 'C:\\Windows\\System32;C:\\Tools;C:\\Users\\demo\\bin',
      Shared: 'user',
      SystemOnly: 'C:\\Windows\\System32',
      UserProfile: 'C:\\Users\\demo',
      Unresolved: '%NOT_DEFINED%',
    })
    expect(mergeWindowsEnvironmentRegistry(
      parseWindowsEnvironmentRegistryDump(dump(['    Expand    REG_EXPAND_SZ    %SystemRoot%\\System32'])),
      new Map(),
      { SystemRoot: 'D:\\Win' },
    )).toEqual({ Expand: 'D:\\Win\\System32' })
  })

  it('reads both registry hives and returns the merged environment', async () => {
    const spawn = vi.fn((spec: SubprocessSpawnSpec) => registryHandle(
      spec.argv[2] === USER_KEY
        ? dump(['    UserOnly    REG_SZ    user'])
        : dump(['    SystemOnly    REG_SZ    system']),
    ))
    const environment = await readWindowsEnvironment({ spawn }, new AbortController().signal)
    expect(spawn.mock.calls.map(call => call[0].argv)).toEqual([
      ['reg.exe', 'query', SYSTEM_KEY],
      ['reg.exe', 'query', USER_KEY],
    ])
    expect(environment).toMatchObject({ SystemOnly: 'system', UserOnly: 'user' })
  })

  it('returns undefined instead of failing the bash call when a registry read fails', async () => {
    const failed = vi.fn(() => registryHandle('', 1))
    expect(await readWindowsEnvironment({ spawn: failed }, new AbortController().signal)).toBeUndefined()
    const thrown = vi.fn(() => { throw new Error('reg unavailable') })
    expect(await readWindowsEnvironment({ spawn: thrown }, new AbortController().signal)).toBeUndefined()
  })
})
