import { REASONING_SEED_MODELS_PATH } from '../../shared/seed-contracts.ts'

const FRESH_MS = 5_000

let snapshot: ReadonlySet<string> | null = null
let lastLoadedAt = 0
let inFlight: Promise<void> | undefined
const listeners = new Set<() => void>()

export function subscribeSeedDisabledModels(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function getSeedDisabledModelsSnapshot(): ReadonlySet<string> | null {
  return snapshot
}

export function setSeedDisabledModels(ids: readonly string[]): void {
  lastLoadedAt = Date.now()
  const next = new Set(ids)
  if (snapshot !== null && snapshot.size === next.size) {
    let same = true
    for (const id of next) {
      if (!snapshot.has(id)) { same = false; break }
    }
    if (same) return
  }
  snapshot = next
  for (const listener of listeners) listener()
}

export function refreshSeedDisabledModels(force = false): Promise<void> {
  if (!force && snapshot !== null && Date.now() - lastLoadedAt < FRESH_MS) return Promise.resolve()
  inFlight ??= (async () => {
    try {
      const response = await fetch(REASONING_SEED_MODELS_PATH, { credentials: 'same-origin' })
      const envelope = await response.json().catch(() => null) as {
        ok?: boolean
        value?: { disabledModelIds?: unknown }
      } | null
      const ids = envelope?.value?.disabledModelIds
      if (!response.ok || envelope?.ok !== true || !Array.isArray(ids)) return
      setSeedDisabledModels(ids.filter((id): id is string => typeof id === 'string'))
    } catch {
      // 拉取失败保留已有快照；请求是否插入示范仍由宿主过滤决定
    }
  })().finally(() => { inFlight = undefined })
  return inFlight
}
