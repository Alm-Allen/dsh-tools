export const PLUGIN_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000

export interface PluginUpdateNotice {
  readonly name: string
  readonly installedVersion: string
  readonly latestVersion: string
}

export interface PluginUpdateState {
  readonly phase: 'idle' | 'checking' | 'ready' | 'failed'
  readonly updates: readonly PluginUpdateNotice[]
  readonly checkedAt: number | null
  readonly error: string | null
}

export interface PluginUpdateRemoteAnswer<T> {
  readonly ok: boolean
  readonly value?: T
  readonly error?: { readonly message?: string }
}

export interface PluginUpdateBundle {
  readonly name: string
  readonly installed: boolean
  readonly version?: string
  readonly update?: 'registry' | 'git'
}

export interface PluginUpdateVersion {
  readonly version: string
  readonly bundle: boolean
  readonly prerelease: boolean
  readonly deprecated?: string
  readonly incompatible?: unknown
}

export type PluginUpdateVersionList =
  | { readonly status: 'listed'; readonly installed: string; readonly registry?: string | null; readonly versions: readonly PluginUpdateVersion[] }
  | { readonly status: 'refused'; readonly problem: string; readonly reason: string }

export interface PluginUpdateRemote {
  listBundles(options: Record<string, never>): Promise<PluginUpdateRemoteAnswer<readonly PluginUpdateBundle[]>>
  listVersions(packageName: string, options: Record<string, never>): Promise<PluginUpdateRemoteAnswer<PluginUpdateVersionList>>
}

export interface PluginUpdateMonitorOptions {
  getRemote: () => PluginUpdateRemote | undefined
  intervalMs?: number
  now?: () => number
}

export interface PluginUpdateMonitor {
  getSnapshot(): PluginUpdateState
  subscribe(listener: () => void): () => void
  checkNow(): Promise<void>
  start(): () => void
}

/** A newer stable version that can replace this installed bundle. */
export function selectPluginUpdate(versionList: PluginUpdateVersionList): PluginUpdateVersion | undefined {
  if (versionList.status !== 'listed') return undefined
  return versionList.versions.find(version =>
    version.bundle && version.incompatible === undefined && version.deprecated === undefined && !version.prerelease)
}

export function createPluginUpdateMonitor(options: PluginUpdateMonitorOptions): PluginUpdateMonitor {
  let state: PluginUpdateState = { phase: 'idle', updates: [], checkedAt: null, error: null }
  const listenerSet = new Set<() => void>()
  let inFlight: Promise<void> | undefined
  let started = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const intervalMs = options.intervalMs ?? PLUGIN_UPDATE_CHECK_INTERVAL_MS
  const now = options.now ?? Date.now

  const publish = (next: PluginUpdateState): void => {
    state = next
    for (const listener of listenerSet) listener()
  }

  const checkNow = (): Promise<void> => {
    if (inFlight !== undefined) return inFlight
    const run = (async () => {
      const remote = options.getRemote()
      if (remote === undefined) {
        publish({ ...state, phase: 'failed', error: 'Plugin manager is unavailable.' })
        return
      }
      publish({ ...state, phase: 'checking', error: null })
      try {
        const bundleAnswer = await remote.listBundles({})
        if (!bundleAnswer.ok || bundleAnswer.value === undefined) {
          throw new Error(bundleAnswer.error?.message ?? 'Could not list installed plugins.')
        }
        const updateList: PluginUpdateNotice[] = []
        for (const bundle of bundleAnswer.value) {
          if (!bundle.installed || bundle.update !== 'registry' || bundle.version === undefined || bundle.version === '') continue
          const versionAnswer = await remote.listVersions(bundle.name, {})
          if (!versionAnswer.ok || versionAnswer.value === undefined) {
            throw new Error(versionAnswer.error?.message ?? 'Could not list plugin versions.')
          }
          if (versionAnswer.value.status === 'refused') throw new Error(versionAnswer.value.reason)
          const candidate = selectPluginUpdate(versionAnswer.value)
          if (candidate === undefined) continue
          updateList.push({ name: bundle.name, installedVersion: bundle.version, latestVersion: candidate.version })
        }
        updateList.sort((left, right) => left.name.localeCompare(right.name))
        publish({ phase: 'ready', updates: updateList, checkedAt: now(), error: null })
      } catch (error) {
        publish({ ...state, phase: 'failed', error: error instanceof Error ? error.message : String(error) })
      }
    })()
    inFlight = run.finally(() => { inFlight = undefined })
    return inFlight
  }

  function stop(): void {
    started = false
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }

  function schedule(delay: number): void {
    if (!started || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void checkNow().finally(() => { schedule(intervalMs) })
    }, delay)
  }

  function start(): () => void {
    if (!started) {
      started = true
      schedule(0)
    }
    return stop
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listenerSet.add(listener)
      return () => { listenerSet.delete(listener) }
    },
    checkNow,
    start,
  }
}
