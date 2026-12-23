interface DesktopUpdateButtonLike {
  hasAttribute(name: string): boolean
}

export function isOfficialDesktopUpdateButton(button: DesktopUpdateButtonLike, inLauncher: boolean): boolean {
  // 连接指示器有 data-phase，设置入口在 settings.launcher；剩下的同排按钮就是桌面更新入口
  return !inLauncher && !button.hasAttribute('data-phase')
}

// 官方入口的状态文案随语言和阶段变化，只按同一行里的结构位置识别，避免漏掉检查中、下载进度等状态
export function hideOfficialDesktopUpdateButton(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): () => void {
  if (doc === undefined) return () => {}
  const hidden = new Map<HTMLElement, string | null>()
  const scan = (): void => {
    const settings = doc.querySelector<HTMLElement>('[data-slot="sidebar.settings"]')
    if (settings === null) return
    const launcher = settings.querySelector<HTMLElement>('[data-slot="settings.launcher"]')
    const row = launcher?.parentElement
    if (launcher === null || row === null || row === undefined) return
    for (const button of row.querySelectorAll<HTMLElement>('button')) {
      if (!isOfficialDesktopUpdateButton(button, launcher.contains(button))) continue
      if (hidden.has(button)) continue
      hidden.set(button, button.getAttribute('style'))
      button.style.setProperty('display', 'none', 'important')
    }
  }
  scan()
  const observer = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(scan)
  observer?.observe(doc.documentElement, { childList: true, subtree: true })
  return () => {
    observer?.disconnect()
    for (const [button, style] of hidden) {
      if (style === null) button.removeAttribute('style')
      else button.setAttribute('style', style)
    }
    hidden.clear()
  }
}
