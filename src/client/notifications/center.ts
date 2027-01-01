export type NotificationAction =
  | { readonly type: 'open-plugin'; readonly packageName: string; readonly update?: { from: string; to: string }; readonly restart?: PluginRestartState }
  | { readonly type: 'open-session'; readonly sessionId: string }
  | { readonly type: 'desktop-update'; readonly phase: DesktopUpdateNotificationPhase; readonly percent?: number }

export const PLUGIN_RESTART_REASONS = ['no-hmr', 'package-moved', 'host-module', 'unmanaged-plugin', 'module-comparison'] as const
export type PluginRestartReason = typeof PLUGIN_RESTART_REASONS[number]

export interface PluginRestartState {
  readonly version: string
  readonly reason?: PluginRestartReason
}

export const DESKTOP_UPDATE_NOTIFICATION_PHASES = ['available', 'downloading', 'verifying', 'installing', 'ready', 'error'] as const
export type DesktopUpdateNotificationPhase = typeof DESKTOP_UPDATE_NOTIFICATION_PHASES[number]

export interface NotificationBubbleQuestionOption {
  readonly label: string
  readonly description?: string
}

export interface NotificationBubbleQuestionItem {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly draft?: string
  readonly header?: string
  readonly options?: readonly NotificationBubbleQuestionOption[]
  readonly multiSelect?: boolean
}

export interface NotificationBubbleQuestion {
  readonly sessionId: string
  readonly key: string
  readonly questions: readonly NotificationBubbleQuestionItem[]
}

export interface NotificationBubble {
  readonly persistent?: boolean
  readonly pinned?: boolean
  readonly question?: NotificationBubbleQuestion
}

export interface NotificationRecord {
  readonly id: string
  readonly source: string
  readonly title: string
  readonly message: string
  readonly createdAt: number
  readonly transient?: boolean
  readonly read?: boolean
  readonly action?: NotificationAction
  readonly bubble?: NotificationBubble
  readonly bubbleDismissed?: boolean
}

export interface NotificationInput extends Omit<NotificationRecord, 'createdAt'> {
  readonly createdAt?: number
}

export function isPendingUpdateNotification(record: NotificationRecord): boolean {
  if (record.source === 'desktop-update') return true
  return record.source === 'plugin-update' && record.action?.type === 'open-plugin'
    && (record.action.update !== undefined || record.action.restart !== undefined)
}

export function isRestartRequiredNotification(record: NotificationRecord): boolean {
  return record.source === 'plugin-update' && record.action?.type === 'open-plugin' && record.action.restart !== undefined
}

export function isPinnedNotificationRecord(record: NotificationRecord): boolean {
  return record.bubble?.pinned === true || isPendingUpdateNotification(record)
}

function limitRecords(records: NotificationRecord[], limit: number): NotificationRecord[] {
  records.sort((left, right) => right.createdAt - left.createdAt)
  if (records.length <= limit) return records
  // 普通消息挤满列表时，优先保留仍需操作的更新
  let slots = limit - records.filter(isPinnedNotificationRecord).length
  return records.filter(record => isPinnedNotificationRecord(record) || slots-- > 0).slice(0, limit)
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
  getBubbleSnapshot(): readonly NotificationRecord[]
  subscribe(listener: () => void): () => void
  publish(...notifications: NotificationInput[]): boolean
  publishBubble(...notifications: NotificationInput[]): boolean
  archiveBubbles(id?: string): void
  markRead(...ids: string[]): void
  dismiss(id: string): void
  dismissSessions(sessionIds: readonly string[]): void
  replace(notification: NotificationInput): void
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
  if (record.read !== undefined && typeof record.read !== 'boolean') return false
  if (record.bubbleDismissed !== undefined && typeof record.bubbleDismissed !== 'boolean') return false
  if (record.bubble !== undefined && !isNotificationBubble(record.bubble)) return false
  if (record.action === undefined) return true
  if (typeof record.action !== 'object' || record.action === null) return false
  const action = record.action as Record<string, unknown>
  if (action.type === 'open-session') return typeof action.sessionId === 'string'
  if (action.type === 'desktop-update') {
    return (action.percent === undefined || (typeof action.percent === 'number' && Number.isFinite(action.percent)))
      && typeof action.phase === 'string'
      && (DESKTOP_UPDATE_NOTIFICATION_PHASES as readonly string[]).includes(action.phase)
  }
  if (action.type !== 'open-plugin' || typeof action.packageName !== 'string') return false
  if (action.update !== undefined && (typeof action.update !== 'object' || action.update === null
    || !('from' in action.update) || typeof action.update.from !== 'string'
    || !('to' in action.update) || typeof action.update.to !== 'string')) return false
  if (action.restart === undefined) return true
  if (typeof action.restart !== 'object' || action.restart === null || !('version' in action.restart) || typeof action.restart.version !== 'string') return false
  const restart = action.restart as Record<string, unknown>
  if (restart.reason === undefined) return true
  return typeof restart.reason === 'string' && (PLUGIN_RESTART_REASONS as readonly string[]).includes(restart.reason)
}

function isNotificationBubble(value: unknown): value is NotificationBubble {
  if (typeof value !== 'object' || value === null) return false
  const bubble = value as Record<string, unknown>
  if (bubble.persistent !== undefined && typeof bubble.persistent !== 'boolean') return false
  if (bubble.pinned !== undefined && typeof bubble.pinned !== 'boolean') return false
  if (bubble.question === undefined) return true
  if (typeof bubble.question !== 'object' || bubble.question === null) return false
  const question = bubble.question as Record<string, unknown>
  if (typeof question.sessionId !== 'string' || typeof question.key !== 'string' || !Array.isArray(question.questions)) return false
  return question.questions.every(item => {
    if (typeof item !== 'object' || item === null) return false
    const questionItem = item as Record<string, unknown>
    return typeof questionItem.id === 'string' && typeof questionItem.question === 'string'
      && (questionItem.draft === undefined || typeof questionItem.draft === 'string')
  })
}

export function createNotificationCenter(options: NotificationCenterOptions = {}): NotificationCenter {
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY
  const limit = options.limit ?? DEFAULT_LIMIT
  const listenerSet = new Set<() => void>()
  let records: readonly NotificationRecord[] = []
  let bubbles: readonly NotificationRecord[] = []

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
          records = limitRecords([...unique.values()], limit)
        }
      }
    } catch {
      records = []
    }
  }

  const save = (): void => {
    if (options.storage === undefined) return
    try {
      options.storage.setItem(storageKey, JSON.stringify(records.filter(record => !record.transient)))
    } catch { /* browser storage may be unavailable */ }
  }

  const update = (next: readonly NotificationRecord[], nextBubbles = bubbles): void => {
    if (next === records && nextBubbles === bubbles) return
    if (next !== records) {
      records = next
      save()
    }
    bubbles = nextBubbles
    for (const listener of listenerSet) listener()
  }

  const publish = (notifications: NotificationInput[], bubbleOnly: boolean): boolean => {
    if (notifications.length === 0) return false
    const ids = new Set([...records, ...bubbles].map(record => record.id))
    const added: NotificationRecord[] = []
    for (const notification of notifications) {
      if (ids.has(notification.id)) continue
      ids.add(notification.id)
      added.push({ ...notification, createdAt: notification.createdAt ?? Date.now() })
    }
    if (!added.length) return false
    // 同一毫秒内后投递的排在前面，与逐条发布一致
    const previous = bubbleOnly ? bubbles : records
    const next = limitRecords([...added.reverse(), ...previous], limit)
    if (next.length === previous.length && next.every((record, index) => record === previous[index])) return false
    if (bubbleOnly) update(records, next)
    else update(next)
    return true
  }

  return {
    getSnapshot: () => records,
    getBubbleSnapshot: () => bubbles,
    subscribe: (listener) => {
      listenerSet.add(listener)
      return () => { listenerSet.delete(listener) }
    },
    publish: (...notifications) => publish(notifications, false),
    publishBubble: (...notifications) => publish(notifications, true),
    archiveBubbles: id => {
      const pending = bubbles.filter(record => !record.bubble?.question && (id === undefined || record.id === id))
      if (!pending.length) return
      const archived = new Set(pending)
      update(limitRecords([...pending, ...records], limit), bubbles.filter(record => !archived.has(record)))
    },
    markRead: (...ids) => {
      const selected = new Set(ids)
      if (!records.some(record => !record.read && selected.has(record.id))) return
      update(records.map(record => !record.read && selected.has(record.id) ? { ...record, read: true } : record))
    },
    dismiss: id => {
      const nextRecords = records.filter(record => record.id !== id)
      const nextBubbles = bubbles.filter(record => record.id !== id)
      update(nextRecords.length === records.length ? records : nextRecords, nextBubbles.length === bubbles.length ? bubbles : nextBubbles)
    },
    replace: notification => {
      const index = records.findIndex(record => record.id === notification.id)
      if (index < 0) return
      const next = [...records]
      const previous = records[index]
      next[index] = { ...notification, createdAt: previous.createdAt, ...(previous.read && { read: true }) }
      update(next)
    },
    dismissSessions: sessionIds => {
      if (sessionIds.length === 0) return
      const removed = new Set(sessionIds)
      const belongs = (record: NotificationRecord): boolean =>
        (record.action?.type === 'open-session' && removed.has(record.action.sessionId))
        || (record.bubble?.question !== undefined && removed.has(record.bubble.question.sessionId))
      const nextRecords = records.filter(record => !belongs(record))
      const nextBubbles = bubbles.filter(record => !belongs(record))
      update(nextRecords.length === records.length ? records : nextRecords, nextBubbles.length === bubbles.length ? bubbles : nextBubbles)
    },
    clearAll: () => {
      const next = records.filter(isPinnedNotificationRecord)
      const kept = bubbles.filter(record => record.bubble?.question || isPinnedNotificationRecord(record))
      update(next.length === records.length ? records : next, kept.length === bubbles.length ? bubbles : kept)
    },
  }
}
