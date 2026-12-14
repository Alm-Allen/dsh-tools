export const PLUGIN_ID = '@alm-allen/dsh-tools'

export function installPluginStyle(name: string, css: string, legacyId?: string): () => void {
  if (typeof document === 'undefined') return () => undefined
  const pluginCss = `${PLUGIN_ID}/${name}`
  let element = document.querySelector<HTMLStyleElement>(`style[data-plugin-css="${pluginCss}"]`)
  element ??= legacyId === undefined ? null : document.getElementById(legacyId) as HTMLStyleElement | null
  if (element === null) {
    element = document.createElement('style')
    if (legacyId !== undefined) element.id = legacyId
    document.head.appendChild(element)
  }
  element.dataset.plugin = PLUGIN_ID
  element.dataset.pluginCss = pluginCss
  if (element.textContent !== css) element.textContent = css
  return () => undefined
}
