import { readConfigBoolean, type ConfigFormLike } from '../plugin-settings.ts'
import { isMemoryProjectRegistrationQuestionId } from '../../shared/memory-registration.ts'
import type { NotificationCenter, NotificationInput } from './center.ts'
import type { NotificationLocaleKey } from './locales.ts'
import { createWindowNotices } from './window-notices.ts'

interface Source<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface Interaction {
  key: string
  kind: string
  reason?: string
  toolName?: string
  questions?: readonly {
    id?: string
    question: string
    detail?: string
    header?: string
    options?: readonly { label: string; description?: string }[]
    multiSelect?: boolean
  }[]
}

interface SessionSummary {
  displayTitle: string
  running: boolean
  retainedBy: { mainView?: number }
  updatedAt: number
}

interface SessionValues {
  turnOutline?: readonly { turn: number; response: string }[]
}

export interface SessionNotificationSources {
  sessions: {
    list: Source<{
      ids: readonly string[]
      byId: Record<string, SessionSummary>
      projectionsBySession: Record<string, { values: SessionValues }>
    }>
    binding(id: string): { eventSource: Source<{ entries: readonly {
      type: string
      event?: { type: string; data?: { turn?: number; reason?: { kind?: string } } }
    }[] }> } | undefined
  }
  pending: Source<ReadonlyMap<string, Interaction>>
  remote: {
    $on(event: 'api-session/status', listener: (id: string, running: boolean) => void): () => void
    $on(event: 'api-session/removed', listener: (id: string) => void): () => void
    $on(event: 'api-session/error', listener: (id: string) => void): () => void
  }
  center: NotificationCenter
  form?: ConfigFormLike<Record<string, unknown>>
  openSession(id: string): void
  t(key: NotificationLocaleKey, params?: Record<string, string>): string
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`
}

function preview(value: string | undefined, limit: number): string {
  const text = value?.replace(/\s+/g, ' ').trim() ?? ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function questionBubble(sessionId: string, interaction: Interaction) {
  const questions = (interaction.questions ?? []).flatMap(question => typeof question.id === 'string'
    ? [{
        id: question.id, question: question.question,
        ...(question.detail === undefined ? {} : { detail: question.detail }),
        ...(question.header === undefined ? {} : { header: question.header }),
        ...(question.options === undefined ? {} : { options: question.options }),
        ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
      }]
    : [])
  if (questions.length === 0) return undefined
  return { sessionId, key: interaction.key, questions }
}

export function installSessionNotifications({ sessions, pending, remote, center, form, openSession, t }: SessionNotificationSources): () => void {
  const windows = createWindowNotices(form, openSession)
  const running = new Map<string, { since: number; failed: boolean; timer?: ReturnType<typeof setTimeout> }>()
  const waiting = new Map<string, { id: string; bell: 'pending' | 'sent' | 'seen'; shown: boolean }>()
  const enabled = (field: string) => readConfigBoolean(form, field, true)

  const onRunning = (sessionId: string, active: boolean) => {
    const run = running.get(sessionId)
    if (active) {
      if (run?.timer !== undefined) clearTimeout(run.timer)
      if (!run || run.timer !== undefined) running.set(sessionId, { since: Date.now(), failed: false })
      return
    }
    if (!run || run.timer !== undefined) return
    const focusedAtEnd = (sessions.list.getSnapshot().byId[sessionId]?.retainedBy.mainView ?? 0) > 0
    // 等待 turn/end 和交互状态跟上 running，短暂停顿后继续运行则取消本次提醒
    run.timer = setTimeout(() => {
      const list = sessions.list.getSnapshot()
      const row = list.byId[sessionId]
      running.delete(sessionId)
      if (!row || row.running || pending.getSnapshot().has(sessionId)) return
      const last = list.projectionsBySession[sessionId]?.values.turnOutline?.at(-1)
      const entries = sessions.binding(sessionId)?.eventSource.getSnapshot().entries
      const end = entries?.findLast(entry => entry.type === 'event' && entry.event?.type === 'turn/end')?.event?.data
      const reason = !last || last.turn === end?.turn ? end?.reason?.kind : undefined
      const title = run.failed || reason === 'error' ? t('turnFailed')
        : reason === 'aborted' || reason === 'interrupted' ? t('turnInterrupted') : t('turnDone')
      const message = t('turnElapsed', { name: row.displayTitle, duration: elapsed(Date.now() - run.since) })
      const id = `turn:${sessionId}:${last?.turn ?? run.since}`
      if (!focusedAtEnd && !row.retainedBy.mainView && enabled('turnNotifications')) {
        center.publishBubble({ id, source: 'turn', title, message, action: { type: 'open-session', sessionId } })
      }
      windows.done({ id, sessionId, title, body: [message, preview(last?.response, 120)].filter(Boolean).join('\n') })
    }, 600)
  }

  const scanPending = () => {
    const requests = pending.getSnapshot()
    const { byId } = sessions.list.getSnapshot()
    for (const [sessionId, notice] of waiting) {
      const current = requests.get(sessionId)
      if (current && notice.id === `pending:${sessionId}:${current.key}`) continue
      windows.close(notice.id)
      center.dismiss(notice.id)
      waiting.delete(sessionId)
    }
    const batch: NotificationInput[] = []
    for (const [sessionId, request] of requests) {
      if (!['question', 'plan-review', 'approval'].includes(request.kind)) continue
      const isMemoryRegistration = request.questions?.some(question => isMemoryProjectRegistrationQuestionId(question.id)) === true
      const id = `pending:${sessionId}:${request.key}`
      const notice = waiting.get(sessionId) ?? { id, bell: 'pending' as const, shown: false }
      waiting.set(sessionId, notice)
      const row = byId[sessionId]
      const message = row?.displayTitle ?? sessionId
      const title = isMemoryRegistration ? t('memoryRegistrationTitle')
        : t(request.kind === 'approval' ? 'approval' : request.kind === 'plan-review' ? 'planReview' : 'question')
      if (!isMemoryRegistration && row?.retainedBy.mainView) {
        // 已在主视图看到的待办，切走后也不补发
        if (notice.bell === 'sent') center.dismiss(id)
        notice.bell = 'seen'
      } else if (notice.bell === 'pending' && (isMemoryRegistration || enabled('interactionNotifications'))) {
        const question = request.kind === 'question' ? questionBubble(sessionId, request) : undefined
        const record: NotificationInput = {
          id, source: 'pending', transient: true, title, message, action: { type: 'open-session', sessionId },
        }
        batch.push(question === undefined ? record : { ...record, bubble: { question } })
        notice.bell = 'sent'
      }
      if (!isMemoryRegistration && !notice.shown) {
        const detail = preview(request.questions?.[0]?.question ?? request.reason ?? request.toolName, 140)
        notice.shown = windows.ask({ id, title, sessionId, body: detail ? `${message}\n${detail}` : message })
      }
    }
    center.publishBubble(...batch)
  }

  const scanList = () => {
    const { byId, ids } = sessions.list.getSnapshot()
    for (const record of center.getBubbleSnapshot()) {
      if (record.source === 'turn' && record.action?.type === 'open-session' && byId[record.action.sessionId]?.retainedBy.mainView) center.dismiss(record.id)
    }
    // 已读记录是历史；未读任务卡片与气泡一样，进入来源会话后不再驻留
    for (const record of center.getSnapshot()) {
      if (record.read || record.source !== 'turn' || record.action?.type !== 'open-session') continue
      if ((byId[record.action.sessionId]?.retainedBy.mainView ?? 0) > 0) center.dismiss(record.id)
    }
    for (const sessionId of ids) onRunning(sessionId, byId[sessionId].running)
    for (const [id, run] of running) {
      if (byId[id]) continue
      clearTimeout(run.timer)
      running.delete(id)
    }
    if (waiting.size) scanPending()
  }

  const stops = [
    sessions.list.subscribe(scanList), pending.subscribe(scanPending),
    form?.subscribe(() => {
      if (form.getSnapshot().value?.windowNotifications === 'off') windows.clear()
      scanPending()
    }),
  ]
  // 连接不参与交互时可能拒绝远程事件订阅，主通道仍从会话列表判断状态变化。
  try {
    stops.push(remote.$on('api-session/status', (id, active) => {
      if (sessions.list.getSnapshot().byId[id]) onRunning(id, active)
    }))
    stops.push(remote.$on('api-session/error', id => {
      const run = running.get(id)
      if (run) run.failed = true
    }))
    stops.push(remote.$on('api-session/removed', id => {
      clearTimeout(running.get(id)?.timer)
      running.delete(id)
      waiting.delete(id)
      center.dismissSessions([id])
    }))
  } catch { /* 仅使用已成功订阅的事件 */ }
  window.addEventListener('blur', scanPending)
  window.addEventListener('focus', scanPending)
  document.addEventListener('visibilitychange', scanPending)
  scanList()
  scanPending()
  return () => {
    for (const stop of stops) stop?.()
    window.removeEventListener('blur', scanPending)
    window.removeEventListener('focus', scanPending)
    document.removeEventListener('visibilitychange', scanPending)
    for (const run of running.values()) clearTimeout(run.timer)
    for (const notice of waiting.values()) center.dismiss(notice.id)
    windows.clear()
  }
}
