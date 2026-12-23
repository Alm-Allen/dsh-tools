import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { observeUnreadCards } from '../src/client/notifications/read-visibility.ts'

function setup() {
  vi.useFakeTimers()
  const hasFocus = vi.fn(() => true)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hasFocus, visibilityState: 'visible' }))
  vi.stubGlobal('window', new EventTarget())
  let report: (entries: Partial<IntersectionObserverEntry>[]) => void
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(listener: typeof report) { report = listener }
    observe = vi.fn()
    disconnect = disconnect
  })
  const center = createNotificationCenter()
  const cards = ['a', 'b', 'c'].map(notificationId => ({ dataset: { notificationId } }) as unknown as HTMLElement)
  center.publish(...cards.map(card => ({ id: card.dataset.notificationId!, source: 'test', title: '消息', message: '' })))
  const stop = observeUnreadCards({ querySelectorAll: () => cards } as unknown as HTMLElement, center)
  const show = (...ratios: number[]) => report(ratios.map((ratio, i) => ({
    target: cards[i], isIntersecting: ratio > 0, intersectionRatio: ratio,
  })))
  const unread = () => center.getSnapshot().filter(item => !item.read).map(item => item.id).sort()
  return { show, hasFocus, stop, disconnect, unread }
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
describe('卡片已读', () => {
  it('短暂滑过和只露出边缘不算读过，停留半秒后只标记可见消息', () => {
    const { show, unread, stop } = setup()
    show(1, .6, .59)
    vi.advanceTimersByTime(499)
    expect(unread()).toEqual(['a', 'b', 'c'])
    show(0, .85, .3)
    vi.advanceTimersByTime(500)
    expect(unread()).toEqual(['a', 'c'])
    show(1, 0, .9)
    vi.advanceTimersByTime(500)
    expect(unread()).toEqual([])
    stop()
  })

  it('窗口失焦或关闭列表时不读，重新聚焦后重新计时', () => {
    const { show, hasFocus, stop, disconnect, unread } = setup()
    show(1)
    vi.advanceTimersByTime(350)
    hasFocus.mockReturnValue(false)
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersByTime(800)
    expect(unread()).toHaveLength(3)
    hasFocus.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(500)
    expect(unread()).toEqual(['b', 'c'])
    show(0, 1, 1)
    stop()
    vi.advanceTimersByTime(500)
    expect(disconnect).toHaveBeenCalledOnce()
    expect(unread()).toEqual(['b', 'c'])
  })
})
