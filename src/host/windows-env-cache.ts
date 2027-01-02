import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import { readWindowsEnvironment } from './windows-env.ts'
import { startWindowsEnvironmentWatcher, type WindowsEnvironmentWatchCallbacks } from './windows-env-watch.ts'

type WindowsEnvironment = Readonly<Record<string, string>> | undefined
type WindowsEnvironmentSubprocess = Pick<SubprocessRuntime, 'spawn'>

export interface WindowsEnvironmentCacheDependencies {
  read?: (subprocess: WindowsEnvironmentSubprocess, signal: AbortSignal) => Promise<WindowsEnvironment>
  watch?: (subprocess: WindowsEnvironmentSubprocess, callbacks: WindowsEnvironmentWatchCallbacks) => () => void
}

export interface WindowsEnvironmentCache {
  read(signal: AbortSignal, runCodeToken?: ToolExecutionToken): Promise<WindowsEnvironment>
  dispose(): void
}

export function createWindowsEnvironmentCache(
  subprocess: WindowsEnvironmentSubprocess,
  dependencies: WindowsEnvironmentCacheDependencies = {},
): WindowsEnvironmentCache {
  const read = dependencies.read ?? readWindowsEnvironment
  const watch = dependencies.watch ?? startWindowsEnvironmentWatcher
  let snapshot: Promise<WindowsEnvironment> | undefined
  let runCodeSnapshots = new WeakMap<ToolExecutionToken, Promise<WindowsEnvironment>>()
  let generation = 0
  let watching = false
  let disposed = false
  const invalidate = (): void => {
    generation += 1
    snapshot = undefined
    runCodeSnapshots = new WeakMap()
  }
  const stopWatcher = watch(subprocess, {
    onReady() {
      if (disposed) return
      watching = true
      invalidate()
    },
    onChange() {
      if (disposed) return
      invalidate()
    },
    onUnavailable() {
      if (disposed) return
      watching = false
      invalidate()
    },
  })
  return {
    read(signal: AbortSignal, runCodeToken?: ToolExecutionToken): Promise<WindowsEnvironment> {
      if (disposed) return read(subprocess, signal)
      if (watching) {
        if (snapshot !== undefined) return snapshot
        const started = generation
        let guarded: Promise<WindowsEnvironment>
        guarded = read(subprocess, signal).then((value) => {
          if (value === undefined || started !== generation) {
            if (snapshot === guarded) snapshot = undefined
          }
          return value
        })
        snapshot = guarded
        return guarded
      }
      if (runCodeToken === undefined) return read(subprocess, signal)
      const cached = runCodeSnapshots.get(runCodeToken)
      if (cached !== undefined) return cached
      const pending = read(subprocess, signal).then((value) => {
        if (value === undefined) runCodeSnapshots.delete(runCodeToken)
        return value
      })
      runCodeSnapshots.set(runCodeToken, pending)
      return pending
    },
    dispose() {
      if (disposed) return
      disposed = true
      watching = false
      snapshot = undefined
      runCodeSnapshots = new WeakMap()
      stopWatcher()
    },
  }
}
