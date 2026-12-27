import { describe, expect, it, vi } from 'vitest'
import { createNotificationCenter, type NotificationStorage } from '../src/client/notifications/center.ts'

function memoryStorage(): NotificationStorage & { value: string | null } {
  return {
    value: null,
    getItem(_key: string) { return this.value },
    setItem(_key: string, value: string) { this.value = value },
  }
}

describe('notification center', () => {
  it('keeps a newest-first stream and ignores duplicate notification ids', () => {
    const center = createNotificationCenter()
    const listener = vi.fn()
    center.subscribe(listener)
    expect(center.publish({ id: 'first', source: 'test', title: 'First', message: 'one', createdAt: 10 })).toBe(true)
    center.publish({ id: 'second', source: 'test', title: 'Second', message: 'two', createdAt: 20 })
    center.publish({ id: 'first', source: 'test', title: 'Duplicate', message: 'ignored', createdAt: 30 })
    expect(center.getSnapshot().map(record => record.id)).toEqual(['second', 'first'])
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('commits one snapshot for a batch, including ties and repeated ids', () => {
    const storage = memoryStorage()
    const save = vi.spyOn(storage, 'setItem')
    const center = createNotificationCenter({ storage, limit: 2 })
    const listener = vi.fn()
    center.subscribe(listener)
    const first = { id: 'a', source: 'test', title: 'A', message: '', createdAt: 10 }
    const second = { ...first, id: 'b' }
    expect(center.publish(first, second, { ...first, title: 'ignored' })).toBe(true)
    const snapshot = center.getSnapshot()
    expect(snapshot).toEqual([second, first])
    expect(center.publish(first, second)).toBe(false)
    expect(center.publish({ ...first, id: 'older', createdAt: 5 })).toBe(false)
    expect(center.getSnapshot()).toBe(snapshot)
    expect(save).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('signals an arrival even when both the count and the newest record stay the same', () => {
    const center = createNotificationCenter({ limit: 2 })
    const latest = { id: 'latest', source: 'test', title: 'Latest', message: '', createdAt: 30 }
    center.publish(latest, { ...latest, id: 'old', createdAt: 10 })
    const before = center.getSnapshot()
    center.publish({ ...latest, id: 'incoming', createdAt: 20 })
    const after = center.getSnapshot()
    expect(after).not.toBe(before)
    expect(after[0]).toBe(before[0])
    expect(after.map(record => record.id)).toEqual(['latest', 'incoming'])
  })

  it('keeps bubble-only notices in a separate memory snapshot and never persists them', () => {
    const storage = memoryStorage()
    const center = createNotificationCenter({ storage })
    const listener = vi.fn()
    center.subscribe(listener)
    const bubble = { id: 'pending:b:q', source: 'pending', title: '等待你回答', message: '会话 B', createdAt: 10, transient: true,
      bubble: { question: { sessionId: 'b', key: 'q', questions: [{ id: 'q1', question: '要一起发布吗？' }] } } }

    expect(center.publishBubble(bubble)).toBe(true)
    expect(center.getSnapshot()).toEqual([])
    expect(center.getBubbleSnapshot()).toEqual([bubble])
    expect(storage.value).toBeNull()
    expect(center.publishBubble(bubble)).toBe(false)
    expect(center.publish({ ...bubble, id: 'same-id-card' })).toBe(true)
    expect(center.getSnapshot().map(record => record.id)).toEqual(['same-id-card'])
    expect(center.getBubbleSnapshot().map(record => record.id)).toEqual(['pending:b:q'])
    expect(createNotificationCenter({ storage }).getBubbleSnapshot()).toEqual([])

    center.dismiss(bubble.id)
    expect(center.getBubbleSnapshot()).toEqual([])
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('restores valid records even with a malformed neighbor and applies the current limit', () => {
    const storage = memoryStorage()
    const first = { id: 'a', source: 'test', title: 'A', message: '', createdAt: 10 }
    const latest = { ...first, id: 'b', createdAt: 20 }
    storage.value = JSON.stringify([first, { ...latest, action: null }, first, latest])
    expect(createNotificationCenter({ storage }).getSnapshot()).toEqual([latest, first])
    expect(createNotificationCenter({ storage, limit: 1 }).getSnapshot()).toEqual([latest])
  })

  it('旧记录默认为未读，只持久化读过的卡片，替换内容不重置已读', () => {
    const storage = memoryStorage()
    const old = { id: 'a', source: 'test', title: '旧通知', message: '', createdAt: 1 }
    storage.value = JSON.stringify([old])
    const center = createNotificationCenter({ storage })
    center.publish({ ...old, id: 'b', createdAt: 2 }, { ...old, id: 'c', transient: true, createdAt: 3 })
    expect(center.getSnapshot().every(item => !item.read)).toBe(true)
    const listener = vi.fn()
    center.subscribe(listener)
    center.markRead('a', 'c')
    center.markRead('a', 'unknown')
    expect(listener).toHaveBeenCalledOnce()
    expect(center.getSnapshot().filter(item => !item.read).map(item => item.id)).toEqual(['b'])
    center.replace({ ...old, title: '新标题' })
    const restored = createNotificationCenter({ storage })
    expect(restored.getSnapshot().map(item => [item.id, !!item.read])).toEqual([['b', false], ['a', true]])
    restored.markRead('b')
    expect(restored.getSnapshot().every(item => item.read)).toBe(true)
    restored.publish({ ...old, id: 'new', createdAt: 4 })
    expect(restored.getSnapshot()[0].read).toBeFalsy()
  })

  it('persists the stream and restores it for a new center', () => {
    const storage = memoryStorage()
    const first = createNotificationCenter({ storage })
    first.publish({ id: 'a', source: 'plugin-update', title: '插件更新', message: '有新版本', createdAt: 10 })
    const restored = createNotificationCenter({ storage })
    expect(restored.getSnapshot()).toEqual(first.getSnapshot())
    restored.clearAll()
    expect(restored.getSnapshot()).toEqual([])
    expect(createNotificationCenter({ storage }).getSnapshot()).toEqual([])
  })

  it('drops corrupt persisted content and keeps fewer than the configured limit', () => {
    const storage = memoryStorage()
    storage.value = '{not-json'
    expect(createNotificationCenter({ storage }).getSnapshot()).toEqual([])
    const center = createNotificationCenter({ limit: 2 })
    center.publish({ id: 'a', source: 'test', title: 'A', message: '', createdAt: 1 })
    center.publish({ id: 'b', source: 'test', title: 'B', message: '', createdAt: 2 })
    center.publish({ id: 'c', source: 'test', title: 'C', message: '', createdAt: 3 })
    expect(center.getSnapshot().map(record => record.id)).toEqual(['c', 'b'])
  })

  it('persists bubble metadata and the manual dismiss state for update notices', () => {
    const storage = memoryStorage()
    const center = createNotificationCenter({ storage })
    center.publish({ id: 'plugin-update:a@2', source: 'plugin-update', title: '插件更新', message: 'a 有新版本', createdAt: 1,
      bubble: { persistent: true }, action: { type: 'open-plugin', packageName: 'a', update: { from: '1', to: '2' } } })
    center.replace({ ...center.getSnapshot()[0], bubbleDismissed: true })
    const restored = createNotificationCenter({ storage }).getSnapshot()[0]
    expect(restored.bubble).toEqual({ persistent: true })
    expect(restored.bubbleDismissed).toBe(true)
  })

  it('已消费的气泡不入流，超时只归档指定气泡，打开列表不归档提问', () => {
    const storage = memoryStorage()
    const center = createNotificationCenter({ storage })
    const turn = { id: 'one', source: 'turn', title: '完成', message: 'A', createdAt: 1 }
    center.publishBubble(turn, { ...turn, id: 'two', createdAt: 2 }, { ...turn, id: 'three', createdAt: 3 },
      { ...turn, id: 'ask', bubble: { question: { key: 'q', sessionId: 's', questions: [] } } })
    center.dismiss('one')
    center.archiveBubbles('one')
    expect(storage.value).toBeNull()
    center.archiveBubbles('two')
    expect(center.getSnapshot().map(record => record.id)).toEqual(['two'])
    center.archiveBubbles()
    expect(center.getBubbleSnapshot().map(record => record.id)).toEqual(['ask'])
    expect(createNotificationCenter({ storage }).getSnapshot().map(record => record.id)).toEqual(['three', 'two'])
  })

  it('普通通知不会挤掉旧的待更新记录，重载后仍不可清除', () => {
    const storage = memoryStorage()
    const center = createNotificationCenter({ storage, limit: 2 })
    const turn = { id: 'one', source: 'turn', title: '完成', message: 'A', createdAt: 2 }
    center.publish({ ...turn, id: 'update', createdAt: 1, source: 'plugin-update',
      action: { type: 'open-plugin', packageName: 'a', update: { from: '1', to: '2' } } })
    center.publish(turn, { ...turn, id: 'two', createdAt: 3 })
    expect(center.getSnapshot().map(record => record.id)).toEqual(['two', 'update'])
    const restored = createNotificationCenter({ storage, limit: 1 })
    restored.clearAll()
    expect(restored.getSnapshot().map(record => record.id)).toEqual(['update'])
  })

  it('clearAll keeps pinned version update records and removes ordinary records', () => {
    const center = createNotificationCenter()
    center.publish(
      { id: 'dsh', source: 'desktop-update', title: 'DSH 新版本', message: '新版本', createdAt: 2, bubble: { persistent: true, pinned: true } },
      { id: 'plugin', source: 'plugin-update', title: '插件更新', message: '更新', createdAt: 1, bubble: { persistent: true } },
    )
    center.clearAll()
    expect(center.getSnapshot().map(record => record.id)).toEqual(['dsh'])
  })

  it('持久维护待确认问题不进入通知中心记录或本地存储，清除通知中心也不影响它', () => {
    const storage = memoryStorage()
    const center = createNotificationCenter({ storage })
    center.publish({ id: 'a', source: 'test', title: 'A', message: '', createdAt: 1 })
    center.clearAll()
    const maintenance = { id: 'mq1', taskId: 't1', projectKey: 'alpha', projectName: 'Alpha 项目', prompt: '要登记吗？', detail: null, revision: 1,
      options: [{ label: '登记', value: 'register' }] }
    expect(center.getSnapshot()).toEqual([])
    expect(storage.value).toBe('[]')
    expect(JSON.parse(storage.value ?? '[]')).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: maintenance.id })]))
  })
})
