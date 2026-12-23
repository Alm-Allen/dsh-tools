import type { ConfigFormLike } from '../plugin-settings.ts'

type NoticeChannel = 'ask' | 'done'

interface WindowNotice {
  id: string
  sessionId: string
  title: string
  body: string
}

function windowInSight(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus()
}

// Windows 把来源和 tag 拼成有长度上限的标识，不能直接使用会话 ID
export function noticeTag(channel: NoticeChannel, seed: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${channel}-${hash.toString(36)}`
}

export function createWindowNotices(
  form: ConfigFormLike<Record<string, unknown>> | undefined,
  openSession: (id: string) => void,
) {
  const visible = new Map<string, Notification>()
  const queue: WindowNotice[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let nextTime = 0

  const allowed = () => {
    const settings = form?.getSnapshot()
    if (settings?.status !== 'ready' || typeof Notification === 'undefined' || Notification.permission !== 'granted') return false
    const mode = settings.value?.windowNotifications ?? 'always'
    return mode === 'always' || (mode === 'unfocused' && !windowInSight())
  }

  const show = (channel: NoticeChannel, item: WindowNotice): boolean => {
    if (!allowed()) return false
    try {
      const popup = new Notification(item.title, {
        tag: noticeTag(channel, channel === 'ask' ? item.id : item.sessionId), body: item.body, silent: false,
      })
      visible.set(item.id, popup)
      popup.onclick = () => {
        window.focus()
        openSession(item.sessionId)
        popup.close()
      }
      popup.onclose = popup.onerror = () => { visible.delete(item.id) }
      return true
    } catch {
      return false
    }
  }

  const pump = () => {
    timer = undefined
    if (!queue.length) return
    const delay = nextTime - Date.now()
    if (delay > 0) {
      timer = setTimeout(pump, delay)
      return
    }
    if (show('done', queue.shift()!)) nextTime = Date.now() + 3000
    pump()
  }

  const clear = () => {
    clearTimeout(timer)
    timer = undefined
    queue.length = 0
    for (const popup of visible.values()) popup.close()
    visible.clear()
  }

  return {
    ask: (item: WindowNotice) => show('ask', item),
    done(item: WindowNotice) {
      if (!allowed()) return
      queue.push(item)
      if (timer === undefined) pump()
    },
    close(id: string) {
      visible.get(id)?.close()
      visible.delete(id)
    },
    clear,
  }
}
