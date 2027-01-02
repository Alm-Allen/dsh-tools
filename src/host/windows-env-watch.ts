import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'

const WINDOWS_ENV_WATCH_POLL_MS = 50
const WINDOWS_ENV_WATCH_MAX_OUTPUT_BYTES = 64 * 1024
const WINDOWS_ENV_WATCH_GRACE_MS = 1_000

export interface WindowsEnvironmentWatchCallbacks {
  onReady(): void
  onChange(): void
  onUnavailable(): void
}

const WINDOWS_ENV_WATCH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$source = @'",
  'using System;',
  'using System.Runtime.InteropServices;',
  'public static class DshRegistryWatcher {',
  '  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]',
  '  private static extern int RegOpenKeyExW(IntPtr hKey, string lpSubKey, int ulOptions, int samDesired, out IntPtr phkResult);',
  '  [DllImport("advapi32.dll", SetLastError = true)]',
  '  private static extern int RegNotifyChangeKeyValue(IntPtr hKey, bool bWatchSubtree, int dwNotifyFilter, IntPtr hEvent, bool fAsynchronous);',
  '  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
  '  private static extern IntPtr CreateEventW(IntPtr lpEventAttributes, bool bManualReset, bool bInitialState, string lpName);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  private static extern bool ResetEvent(IntPtr hEvent);',
  '  [DllImport("kernel32.dll", SetLastError = true)]',
  '  private static extern uint WaitForMultipleObjects(uint nCount, IntPtr[] lpHandles, bool bWaitAll, uint dwMilliseconds);',
  '  public static void Watch() {',
  '    IntPtr userKey, machineKey;',
  '    int rc = RegOpenKeyExW(new IntPtr(-2147483647), @"Environment", 0, 0x0010, out userKey);',
  '    if (rc != 0) throw new Exception("RegOpenKeyExW user: " + rc);',
  '    rc = RegOpenKeyExW(new IntPtr(-2147483646), @"SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", 0, 0x0010, out machineKey);',
  '    if (rc != 0) throw new Exception("RegOpenKeyExW machine: " + rc);',
  '    IntPtr userEvent = CreateEventW(IntPtr.Zero, true, false, null);',
  '    IntPtr machineEvent = CreateEventW(IntPtr.Zero, true, false, null);',
  '    if (userEvent == IntPtr.Zero || machineEvent == IntPtr.Zero) throw new Exception("CreateEventW: " + Marshal.GetLastWin32Error());',
  '    rc = RegNotifyChangeKeyValue(userKey, false, 0x4, userEvent, true);',
  '    if (rc != 0) throw new Exception("RegNotifyChangeKeyValue user: " + rc);',
  '    rc = RegNotifyChangeKeyValue(machineKey, false, 0x4, machineEvent, true);',
  '    if (rc != 0) throw new Exception("RegNotifyChangeKeyValue machine: " + rc);',
  '    Console.Out.WriteLine("watching");',
  '    Console.Out.Flush();',
  '    while (true) {',
  '      uint index = WaitForMultipleObjects(2, new IntPtr[] { userEvent, machineEvent }, false, 0xffffffff);',
  '      if (index == 0) {',
  '        ResetEvent(userEvent);',
  '        rc = RegNotifyChangeKeyValue(userKey, false, 0x4, userEvent, true);',
  '      } else if (index == 1) {',
  '        ResetEvent(machineEvent);',
  '        rc = RegNotifyChangeKeyValue(machineKey, false, 0x4, machineEvent, true);',
  '      } else { throw new Exception("WaitForMultipleObjects: " + index); }',
  '      if (rc != 0) throw new Exception("RegNotifyChangeKeyValue rearm: " + rc);',
  '      Console.Out.WriteLine("changed");',
  '      Console.Out.Flush();',
  '    }',
  '  }',
  '}',
  "'@",
  'Add-Type -TypeDefinition $source',
  '[DshRegistryWatcher]::Watch()',
].join('\r\n')

function windowsPowerShellPath(): string {
  const root = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

export function startWindowsEnvironmentWatcher(
  subprocess: Pick<SubprocessRuntime, 'spawn'>,
  callbacks: WindowsEnvironmentWatchCallbacks,
): () => void {
  let stopped = false
  let handle: SubprocessHandle | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  const controller = new AbortController()
  try {
    handle = subprocess.spawn({
      argv: [
        windowsPowerShellPath(), '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(WINDOWS_ENV_WATCH_SCRIPT, 'utf16le').toString('base64'),
      ],
      cwd: process.cwd(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: WINDOWS_ENV_WATCH_MAX_OUTPUT_BYTES }, stderr: { maxBytes: WINDOWS_ENV_WATCH_MAX_OUTPUT_BYTES } },
      graceMs: WINDOWS_ENV_WATCH_GRACE_MS,
      signal: controller.signal,
    })
  } catch (_windowsEnvironmentWatchStartFailed) {
    callbacks.onUnavailable()
    return () => undefined
  }

  let offset = 0
  let scan = ''
  let ready = false
  timer = setInterval(() => {
    if (stopped) return
    const output = handle?.collected.stdout?.readFrom(offset)
    if (output === undefined) return
    offset = output.nextOffset
    if (output.lossy) {
      stop()
      callbacks.onUnavailable()
      return
    }
    scan += output.text
    if (!ready && scan.includes('watching')) {
      ready = true
      callbacks.onReady()
    }
    if (scan.includes('changed')) {
      scan = ''
      callbacks.onChange()
    }
  }, WINDOWS_ENV_WATCH_POLL_MS)

  const stop = (): void => {
    if (stopped) return
    stopped = true
    if (timer !== undefined) clearInterval(timer)
    controller.abort()
    try { handle?.terminate() } catch (_windowsEnvironmentWatchTerminateFailed) { /* 释放失败不阻断卸载 */ }
    void handle?.waitForExit().catch((_windowsEnvironmentWatchExitFailed) => undefined)
  }
  const fail = (): void => {
    if (stopped) return
    stop()
    callbacks.onUnavailable()
  }
  void handle.done.then(fail, fail)
  return stop
}
