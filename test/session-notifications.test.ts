import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { installSessionNotifications, type SessionNotificationSources } from '../src/client/notifications/session-notifications.ts'
import { noticeTag } from '../src/client/notifications/window-notices.ts'
import { MEMORY_PROJECT_REGISTRATION_QUESTION_ID } from '../src/shared/memory-registration.ts'

function source<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    value, getSnapshot: () => value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    notify() { for (const listener of listeners) listener() },
  }
}

function setup(mode = 'always', remoteAvailable = true) {
  vi.useFakeTimers()
  const hasFocus = vi.fn(() => true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hasFocus, visibilityState: 'visible' }))
  vi.stubGlobal('window', Object.assign(new EventTarget(), { focus: vi.fn() }))
  const popups: Popup[] = []
  class Popup {
    static permission = 'granted'
    close = vi.fn()
    onclick?: () => void
    constructor(readonly title: string, readonly options: NotificationOptions) { popups.push(this) }
  }
  vi.stubGlobal('Notification', Popup)
  const row = (name: string) => ({ displayTitle: name, running: false, retainedBy: { mainView: Number(name === 'a') }, updatedAt: 1 })
  const list = source({
    ids: ['a', 'b'], byId: { a: row('a'), b: row('b') },
    projectionsBySession: { b: { values: { turnOutline: [{ turn: 1, response: '私密回复' }] } } },
  })
  const pending = source(new Map<string, { key: string; kind: string; reason?: string; questions?: readonly { id?: string; question: string; detail?: string; header?: string; options?: readonly { label: string; description?: string }[]; multiSelect?: boolean }[] }>())
  const form = source({ status: 'ready' as const, value: { windowNotifications: mode } as Record<string, unknown> })
  const storage = { getItem: () => null, setItem: vi.fn() }
  const center = createNotificationCenter({ storage })
  const openSession = vi.fn()
  const events = new Map<string, (...args: unknown[]) => void>()
  const remote = { $on(name: string, listener: (...args: unknown[]) => void) {
    if (!remoteAvailable) throw new Error('interactions=none')
    events.set(name, listener)
    return () => { events.delete(name) }
  } } as SessionNotificationSources['remote']
  const stop = installSessionNotifications({
    sessions: { list, binding: () => undefined }, pending, remote, center, openSession,
    form: { ...form, set: vi.fn(), unset: vi.fn() }, t: (key, params) => [key, ...Object.values(params ?? {})].join(' '),
  })
  const running = (id: 'a' | 'b', value: boolean) => {
    list.value.byId[id].running = value
    events.get('api-session/status')!(id, value)
    list.notify()
  }
  return { hasFocus, popups, list, pending, form, storage, center, openSession, events, stop, running }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('跨会话和窗口通知', () => {
  it.each(['always', 'unfocused', 'off'])('当前会话完成不进铃铛，窗口通知单独按 %s 生效', mode => {
    const { center, running, popups, list, stop } = setup(mode)
    running('a', true); running('a', false)
    vi.advanceTimersByTime(600)
    list.notify()
    expect(popups).toHaveLength(mode === 'always' ? 1 : 0)
    expect(center.getSnapshot()).toEqual([])
    expect(center.getBubbleSnapshot()).toEqual([])
    stop()
  })

  it('关闭铃铛的任务和待办提醒，不影响窗口通知', () => {
    const { center, running, popups, form, pending, stop } = setup()
    form.value.value.turnNotifications = false
    form.value.value.interactionNotifications = false
    form.notify()
    running('b', true); running('b', false)
    vi.advanceTimersByTime(600)
    pending.value.set('b', { key: 'q', kind: 'question' })
    pending.notify()
    expect(popups.map(item => item.title)).toEqual(['turnDone', 'question'])
    expect(center.getSnapshot()).toHaveLength(0)
    expect(center.getBubbleSnapshot()).toEqual([])
    stop()
  })

  it('前后台同时完成只给后台会话摇铃，弹窗按三秒排队，正文不写本地通知', () => {
    const { center, running, popups, openSession, storage, stop } = setup()
    running('a', true); running('b', true)
    running('a', false); running('b', false)
    vi.advanceTimersByTime(599)
    expect(popups).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(popups).toHaveLength(1)
    expect(center.getSnapshot()).toEqual([])
    expect(storage.setItem).not.toHaveBeenCalled()
    center.archiveBubbles()
    expect(center.getSnapshot().map(item => item.action)).toEqual([
      { type: 'open-session', sessionId: 'b' },
    ])
    vi.advanceTimersByTime(3000)
    expect(popups[1].options.body).toContain('私密回复')
    expect(JSON.stringify(storage.setItem.mock.calls)).not.toContain('私密回复')
    popups[1].onclick?.()
    expect(openSession).toHaveBeenCalledWith('b')
    stop()
    expect(popups[0].close).toHaveBeenCalled()
  })

  it('收到原生移除事件后清掉对应会话气泡和待发任务', () => {
    const { center, running, events, stop } = setup()
    running('b', true); running('b', false)
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot()).toHaveLength(1)
    running('b', true); running('b', false)
    events.get('api-session/removed')!('b')
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot()).toEqual([])
    stop()
    expect(events.has('api-session/removed')).toBe(false)
  })

  it('不支持远程事件的连接仍可通过会话列表收到完成提醒', () => {
    const { center, list, popups, stop } = setup('always', false)
    list.value.byId.b.running = true
    list.notify()
    list.value.byId.b.running = false
    list.notify()
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot().map(item => item.title)).toEqual(['turnDone'])
    expect(popups).toHaveLength(1)
    stop()
  })

  it('聚焦会话的待办只按窗口设置补发弹窗，切走后不会补发铃铛', () => {
    const { center, hasFocus, pending, list, popups, storage, stop } = setup('unfocused')
    pending.value.set('a', { key: 'key', kind: 'approval', reason: '私密审批' })
    pending.notify()
    expect(popups).toHaveLength(0)
    hasFocus.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    list.value.byId.a.retainedBy.mainView = 0
    list.notify()
    expect(popups).toHaveLength(1)
    expect(popups[0].options.body).toContain('私密审批')
    expect(center.getBubbleSnapshot()).toEqual([])
    expect(center.getSnapshot()).toEqual([])
    expect(storage.setItem).not.toHaveBeenCalled()
    pending.value.set('a', { key: 'new', kind: 'plan-review' })
    pending.notify()
    expect(popups[0].close).toHaveBeenCalledOnce()
    expect(center.getBubbleSnapshot().map(item => item.title)).toEqual(['planReview'])
    center.archiveBubbles()
    expect(center.getSnapshot().map(item => item.title)).toEqual(['planReview'])
    expect(storage.setItem).toHaveBeenLastCalledWith(expect.any(String), '[]')
    pending.value.clear(); pending.notify()
    expect(center.getSnapshot()).toHaveLength(0)
    stop()
  })

  it('完成时或延迟投递时已聚焦都不发，切回会话撤销未消费气泡', () => {
    const { center, list, pending, running, storage, stop } = setup()
    running('a', true); running('a', false)
    running('b', true); running('b', false)
    list.value.byId.a.retainedBy.mainView = 0
    list.value.byId.b.retainedBy.mainView = 1
    list.notify()
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot()).toEqual([])
    running('a', true); running('a', false)
    vi.advanceTimersByTime(600)
    pending.value.set('a', { key: 'q', kind: 'question', questions: [{ id: 'one', question: '继续吗' }] })
    pending.notify()
    expect(center.getBubbleSnapshot()).toHaveLength(2)
    list.value.byId.a.retainedBy.mainView = 1
    list.notify()
    list.value.byId.a.retainedBy.mainView = 0
    list.notify()
    expect(center.getBubbleSnapshot()).toEqual([])
    expect(center.getSnapshot()).toEqual([])
    expect(storage.setItem).not.toHaveBeenCalled()
    stop()
  })

  it('未读任务气泡归档成卡片后，进入来源会话仍会移除卡片', () => {
    const { center, running, list, storage, stop } = setup()
    running('b', true); running('b', false)
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot().map(item => item.id)).toEqual(['turn:b:1'])
    center.archiveBubbles()
    expect(center.getSnapshot().map(item => item.id)).toEqual(['turn:b:1'])
    expect(storage.setItem).toHaveBeenLastCalledWith(expect.any(String), JSON.stringify(center.getSnapshot()))
    list.value.byId.b.retainedBy.mainView = 1
    list.notify()
    expect(center.getSnapshot()).toEqual([])
    expect(center.getBubbleSnapshot()).toEqual([])
    expect(storage.setItem).toHaveBeenLastCalledWith(expect.any(String), '[]')
    stop()
  })

  it('进入会话只移除该会话的未读任务卡片，已读历史和其他来源保留', () => {
    const { center, list, stop } = setup()
    const turn = { source: 'turn', title: '任务完成', message: '会话', createdAt: 1, action: { type: 'open-session' as const, sessionId: 'b' } }
    center.publish(
      { ...turn, id: 'turn:b:1' },
      { ...turn, id: 'turn:b:2', createdAt: 2 },
      { ...turn, id: 'turn:c:1', createdAt: 3, action: { ...turn.action, sessionId: 'c' } },
      { id: 'pending:b:q', source: 'pending', transient: true, title: '等待回答', message: '会话', createdAt: 4, action: turn.action },
      { id: 'plugin-update:x@2', source: 'plugin-update', title: '插件更新', message: 'x', createdAt: 5, action: { type: 'open-plugin', packageName: 'x' } },
    )
    center.markRead('turn:b:2')
    list.value.byId.b.retainedBy.mainView = 1
    list.notify()
    expect(center.getSnapshot().map(item => item.id)).toEqual(['plugin-update:x@2', 'pending:b:q', 'turn:c:1', 'turn:b:2'])
    stop()
  })

  it('系统通知关闭不影响铃铛，短暂停顿和等待交互不会误报完成', () => {
    const { running, pending, center, events, popups, stop } = setup('off')
    running('b', true); running('b', false); running('b', true)
    vi.advanceTimersByTime(900)
    expect(center.getSnapshot()).toHaveLength(0)
    pending.value.set('b', { key: 'q', kind: 'question' }); pending.notify()
    running('b', false)
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot().map(item => item.title)).toEqual(['question'])
    pending.value.clear(); pending.notify()
    running('b', true); events.get('api-session/error')!('b'); running('b', false)
    vi.advanceTimersByTime(600)
    expect(center.getBubbleSnapshot()[0].title).toBe('turnFailed')
    expect(popups).toHaveLength(0)
    stop()
  })

  it('通知排队期间关闭系统弹窗会清理队列，但不影响铃铛', () => {
    const { center, form, running, popups, stop } = setup()
    running('a', true); running('b', true)
    running('a', false); running('b', false)
    vi.advanceTimersByTime(600)
    form.value.value.windowNotifications = 'off'
    form.notify()
    form.value.value.windowNotifications = 'always'
    form.notify()
    vi.advanceTimersByTime(4000)
    expect(popups).toHaveLength(1)
    expect(popups[0].close).toHaveBeenCalledOnce()
    expect(center.getBubbleSnapshot()).toHaveLength(1)
    stop()
  })

  it('短标签稳定，卸载取消延迟任务和订阅', () => {
    const tag = noticeTag('done', 'a'.repeat(200))
    expect(tag.length).toBeLessThanOrEqual(12)
    expect(tag).toBe(noticeTag('done', 'a'.repeat(200)))
    const { running, stop, events, popups, center } = setup()
    running('b', true); running('b', false)
    stop(); vi.runAllTimers()
    expect(events.size).toBe(0)
    expect(popups).toHaveLength(0)
    expect(center.getSnapshot()).toHaveLength(0)
    expect(center.getBubbleSnapshot()).toEqual([])
  })

  it('其他会话的提问只进入内存气泡快照，不生成通知卡片，当前会话不推送到铃铛', () => {
    const { center, pending, stop } = setup()
    pending.value.set('a', { key: 'qa', kind: 'question', questions: [{ id: 'q1', question: '当前会话的问题' }] })
    pending.value.set('b', { key: 'qb', kind: 'question', questions: [{ id: 'q2', question: '要一起发布吗？', detail: '确认后会继续', header: '发布确认', options: [{ label: '要' }, { label: '不要' }], multiSelect: false }] })
    pending.notify()
    expect(center.getSnapshot()).toEqual([])
    expect(center.getBubbleSnapshot()).toHaveLength(1)
    expect(center.getBubbleSnapshot()[0]).toMatchObject({
      id: 'pending:b:qb', source: 'pending', transient: true, title: 'question', message: 'b',
      action: { type: 'open-session', sessionId: 'b' },
    })
    expect(center.getBubbleSnapshot()[0].bubble).toEqual({ question: {
      sessionId: 'b', key: 'qb', questions: [{ id: 'q2', question: '要一起发布吗？', detail: '确认后会继续', header: '发布确认', options: [{ label: '要' }, { label: '不要' }], multiSelect: false }],
    } })
    pending.value.clear(); pending.notify()
    expect(center.getBubbleSnapshot()).toEqual([])
    stop()
  })

  it('项目记忆登记在铃铛中确认，当前会话也显示且不受其他互动提醒开关影响', () => {
    const { center, pending, form, popups, stop } = setup()
    ;(form.value.value as Record<string, unknown>).interactionNotifications = false
    form.notify()
    pending.value.set('a', {
      key: 'registration', kind: 'question',
      questions: [{
        id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID, question: '登记吗？',
        options: [{ label: 'packages/a' }, { label: 'packages/b' }], multiSelect: true,
      }],
    })
    pending.notify()
    expect(center.getBubbleSnapshot()).toHaveLength(1)
    expect(center.getBubbleSnapshot()[0]).toMatchObject({
      id: 'pending:a:registration', title: 'memoryRegistrationTitle',
      bubble: { question: { sessionId: 'a', key: 'registration' } },
    })
    expect(center.getBubbleSnapshot()[0]!.bubble!.question!.questions[0]!.id).toBe(MEMORY_PROJECT_REGISTRATION_QUESTION_ID)
    expect(center.getSnapshot()).toEqual([])
    expect(popups).toHaveLength(0)
    pending.value.clear(); pending.notify()
    expect(center.getBubbleSnapshot()).toEqual([])
    stop()
  })
})
