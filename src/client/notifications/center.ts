export interface NotificationAction {
  readonly type: 'open-plugin'
  readonly packageName: string
}

export interface NotificationRecord {
  readonly id: string
  readonly source: string
  readonly title: string
  readonly message: string
  readonly createdAt: number
  readonly action?: NotificationAction
}

export interface NotificationInput extends Omit<NotificationRecord, 'createdAt'> {
  readonly createdAt?: number
}

export interface NotificationStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface NotificationCenterOptions {
  storage?: NotificationStorage
  storageKey?: string
  limit?: number
}

export interface NotificationCenter {
  getSnapshot(): readonly NotificationRecord[]
  subscribe(listener: () => void): () => void
  publish(...notifications: NotificationInput[]): boolean
  clearAll(): void
}

const DEFAULT_STORAGE_KEY = 'dsh-tools.notification-center.v1'
const DEFAULT_LIMIT = 50

function isNotificationRecord(value: unknown): value is NotificationRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || typeof record.source !== 'string') return false
  if (typeof record.title !== 'string' || typeof record.message !== 'string') return false
  if (typeof record.createdAt !== 'number' || !Number.isFinite(record.createdAt)) return false
  if (record.action === undefined) return true
  if (typeof record.action !== 'object' || record.action === null) return false
  const action = record.action as Record<string, unknown>
  return action.type === 'open-plugin' && typeof action.packageName === 'string'
}

export function createNotificationCenter(options: NotificationCenterOptions = {}): NotificationCenter {
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY
  const limit = options.limit ?? DEFAULT_LIMIT
  const listenerSet = new Set<() => void>()
  let records: readonly NotificationRecord[] = []

  if (options.storage !== undefined) {
    try {
      const saved = options.storage.getItem(storageKey)
      if (saved !== null) {
        const parsed = JSON.parse(saved) as unknown
        if (Array.isArray(parsed)) {
          const unique = new Map<string, NotificationRecord>()
          for (const record of parsed) {
            if (isNotificationRecord(record) && !unique.has(record.id)) unique.set(record.id, record)
          }
          records = [...unique.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit)
        }
      }
    } catch {
      records = []
    }
  }

  const save = (): void => {
    if (options.storage === undefined) return
    try { options.storage.setItem(storageKey, JSON.stringify(records)) } catch { /* browser storage may be unavailable */ }
  }

  const update = (next: readonly NotificationRecord[]): void => {
    records = next
    save()
    for (const listener of listenerSet) listener()
  }

  return {
    getSnapshot: () => records,
    subscribe: (listener) => {
      listenerSet.add(listener)
      return () => { listenerSet.delete(listener) }
    },
    publish: (...notifications) => {
      if (notifications.length === 0) return false
      const ids = new Set(records.map(record => record.id))
      const added: NotificationRecord[] = []
      for (const notification of notifications) {
        if (ids.has(notification.id)) continue
        ids.add(notification.id)
        added.push({ ...notification, createdAt: notification.createdAt ?? Date.now() })
      }
      if (added.length === 0) return false
      // 同一毫秒内后投递的排在前面，与逐条发布一致
      const next = [...added.reverse(), ...records].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit)
      if (next.length === records.length && next.every((record, index) => record === records[index])) return false
      update(next)
      return true
    },
    clearAll: () => {
      if (records.length > 0) update([])
    },
  }
}
