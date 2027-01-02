import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { deadline } from '@deepseek-ai/dsh-timeout'

const WINDOWS_ENV_SYSTEM_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const WINDOWS_ENV_USER_KEY = 'HKCU\\Environment'
const WINDOWS_ENV_READ_TIMEOUT_MS = 2_000
const WINDOWS_ENV_MAX_OUTPUT_BYTES = 1024 * 1024
const WINDOWS_ENV_GRACE_MS = 1_000

interface WindowsEnvironmentRegistryValue {
  data: string
  expand: boolean
}

/**
 * 解析单个环境键的 `reg.exe query` 输出。环境块只接受字符串值，
 * 类型决定其中的 `%NAME%` 引用是否展开。
 */
export function parseWindowsEnvironmentRegistryDump(dump: string): Map<string, WindowsEnvironmentRegistryValue> {
  const values = new Map<string, WindowsEnvironmentRegistryValue>()
  for (const line of dump.split(/\r?\n/)) {
    const match = /^\s+(.*?)\s+(REG_SZ|REG_EXPAND_SZ)(?:\s+(.*))?$/.exec(line)
    if (match === null) continue
    const name = match[1]
    if (name.length === 0 || /^\(.*\)$/.test(name)) continue
    values.set(name, { data: match[3] ?? '', expand: match[2] === 'REG_EXPAND_SZ' })
  }
  return values
}

function appendWindowsPath(systemPath: string, userPath: string): string {
  const left = systemPath.replace(/;+$/, '')
  const right = userPath.replace(/^;+/, '')
  if (left.length === 0) return right
  if (right.length === 0) return left
  return `${left};${right}`
}

function expandWindowsEnvironmentValue(
  value: string,
  values: ReadonlyMap<string, WindowsEnvironmentRegistryValue>,
  ambient: ReadonlyMap<string, string>,
): string {
  let expanded = value
  for (let pass = 0; pass < 10; pass++) {
    let changed = false
    const next = expanded.replace(/%([^%]+)%/g, (token, name: string) => {
      const key = name.toUpperCase()
      const replacement = values.get(key)?.data ?? ambient.get(key)
      if (replacement === undefined) return token
      changed = true
      return replacement
    })
    if (!changed || next === expanded) break
    expanded = next
  }
  return expanded
}

/**
 * 合并系统级和用户级注册表环境。用户值覆盖系统值，
 * 只有 Path 例外：Windows 会把用户 Path 追加在系统 Path 后面。
 */
export function mergeWindowsEnvironmentRegistry(
  system: ReadonlyMap<string, WindowsEnvironmentRegistryValue>,
  user: ReadonlyMap<string, WindowsEnvironmentRegistryValue>,
  ambient: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const merged = new Map<string, WindowsEnvironmentRegistryValue & { name: string }>()
  for (const [name, value] of system) merged.set(name.toUpperCase(), { name, ...value })
  for (const [name, value] of user) {
    const key = name.toUpperCase()
    const previous = merged.get(key)
    if (key === 'PATH' && previous !== undefined) {
      merged.set(key, {
        name: previous.name,
        data: appendWindowsPath(previous.data, value.data),
        expand: previous.expand || value.expand,
      })
      continue
    }
    merged.set(key, { name, ...value })
  }

  const ambientValues = new Map<string, string>()
  for (const [name, value] of Object.entries(ambient)) {
    if (value !== undefined) ambientValues.set(name.toUpperCase(), value)
  }
  const environment: Record<string, string> = {}
  for (const value of merged.values()) {
    environment[value.name] = value.expand
      ? expandWindowsEnvironmentValue(value.data, merged, ambientValues)
      : value.data
  }
  return environment
}

async function readWindowsEnvironmentKey(
  subprocess: Pick<SubprocessRuntime, 'spawn'>,
  key: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  let handle: SubprocessHandle | undefined
  try {
    handle = subprocess.spawn({
      argv: ['reg.exe', 'query', key],
      cwd: process.cwd(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: WINDOWS_ENV_MAX_OUTPUT_BYTES },
        stderr: { maxBytes: WINDOWS_ENV_MAX_OUTPUT_BYTES },
      },
      graceMs: WINDOWS_ENV_GRACE_MS,
      signal,
    })
    const outcome = await handle.done
    if (outcome.exitCode !== 0 || outcome.signal !== null) return undefined
    const stdout = handle.collected.stdout?.readFrom(0)
    if (stdout === undefined || stdout.lossy || stdout.text.length === 0) return undefined
    return stdout.text
  } catch (_windowsEnvironmentReadFailed) {
    // 读取失败时沿用 subprocess 清洗后的继承环境，不让 bash 调用失败
    return undefined
  } finally {
    try { await handle?.waitForExit() } catch (_windowsEnvironmentCleanupFailed) { /* 释放失败不覆盖读取结果 */ }
  }
}

/**
 * 为一次 Git Bash 调用读取当前的 Windows 用户级和系统级注册表环境。
 * 读取失败或不完整时返回 undefined，由调用方沿用继承环境。
 */
export async function readWindowsEnvironment(
  subprocess: Pick<SubprocessRuntime, 'spawn'>,
  signal: AbortSignal,
): Promise<Record<string, string> | undefined> {
  const readDeadline = deadline(signal, WINDOWS_ENV_READ_TIMEOUT_MS, 'WINDOWS_ENV_READ_TIMEOUT')
  try {
    const [systemDump, userDump] = await Promise.all([
      readWindowsEnvironmentKey(subprocess, WINDOWS_ENV_SYSTEM_KEY, readDeadline.signal),
      readWindowsEnvironmentKey(subprocess, WINDOWS_ENV_USER_KEY, readDeadline.signal),
    ])
    if (systemDump === undefined || userDump === undefined) return undefined
    return mergeWindowsEnvironmentRegistry(
      parseWindowsEnvironmentRegistryDump(systemDump),
      parseWindowsEnvironmentRegistryDump(userDump),
    )
  } catch (_windowsEnvironmentReadFailed) {
    return undefined
  } finally {
    readDeadline[Symbol.dispose]()
  }
}
