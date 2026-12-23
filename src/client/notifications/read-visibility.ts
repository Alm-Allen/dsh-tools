import type { NotificationCenter } from './center.ts'

/** Only count cards that stay in view. Scrolling past a card or hiding the window isn't a read. */
export function observeUnreadCards(stream: HTMLElement, center: NotificationCenter): () => void {
  const visible = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    clearTimeout(timer)
    if (!visible.size || document.visibilityState !== 'visible' || !document.hasFocus()) return
    timer = setTimeout(() => center.markRead(...visible), 500)
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset.notificationId
      if (!id) continue
      if (entry.isIntersecting && entry.intersectionRatio >= 0.6) visible.add(id)
      else visible.delete(id)
    }
    schedule()
  }, { threshold: 0.6 })
  for (const card of stream.querySelectorAll('[data-notification-unread]')) observer.observe(card)
  window.addEventListener('focus', schedule)
  window.addEventListener('blur', schedule)
  document.addEventListener('visibilitychange', schedule)
  return () => {
    clearTimeout(timer)
    observer.disconnect()
    window.removeEventListener('focus', schedule)
    window.removeEventListener('blur', schedule)
    document.removeEventListener('visibilitychange', schedule)
  }
}
