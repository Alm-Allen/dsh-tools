import { useSyncExternalStore } from 'react'
import { BRAND_MARKS, type BrandMarkKey } from './model-brand/brand-svg.ts'
import { MODEL_BRAND_RULES } from './model-brand/model-brand-rules.ts'

export interface ModelBrandGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name: string }[]
}

/** 模型自己的品牌优先；规则来自供应商模型清单使用的同一份表，认不出就不画标记 */
export function modelBrandMark(modelId: string, modelName?: string): BrandMarkKey | null {
  const id = modelId.toLowerCase()
  const name = modelName?.toLowerCase() ?? ''
  const candidates = name === '' || name === id ? [id] : [id, name]
  for (const candidate of candidates) {
    for (const rule of MODEL_BRAND_RULES) {
      if (rule.re.test(candidate)) return rule.mark
    }
  }
  return null
}

/** 分组标题的标记：先读供应商身份，只有全组模型都是同一品牌时才用该品牌 */
export function groupBrandMark(group: ModelBrandGroup): BrandMarkKey | null {
  const own = modelBrandMark(group.id, group.name)
  if (own !== null) return own
  let shared: BrandMarkKey | null = null
  for (const model of group.models) {
    const mark = modelBrandMark(model.id, model.name)
    if (mark === null) return null
    if (shared === null) shared = mark
    if (shared !== mark) return null
  }
  return shared
}

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined' || document.body === null) return () => {}
  const observer = new MutationObserver(onStoreChange)
  observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
  return () => observer.disconnect()
}

function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme') === true
}

/** 品牌原稿同时有彩色版和深色单色版，按 DSH 的 body 主题属性只渲染其中一版 */
export function brandMarkBody(mark: BrandMarkKey, dark: boolean): string {
  const { body } = BRAND_MARKS[mark]
  const mono = /<g\b[^>]*class="[^"]*dsh-mbrand-mono[^"]*"[^>]*>/.exec(body)
  if (mono === null) return body
  // 同时带两个类的是同一张图两套主题通用，不能拆
  if (mono[0].includes('dsh-mbrand-color')) return body
  return dark ? body.slice(mono.index) : body.slice(0, mono.index)
}

/** 模型 logo 只作装饰；模型认不出时不占位，避免把经销商的标当成模型品牌 */
export function ModelLogo({ mark, size = 18 }: { readonly mark: BrandMarkKey | null; readonly size?: number }): React.JSX.Element | null {
  const dark = useSyncExternalStore(subscribeTheme, isDarkTheme, () => false)
  if (mark === null) return null
  const art = BRAND_MARKS[mark]
  return <svg aria-hidden="true" data-model-logo={mark} viewBox={art.viewBox} width={size} height={size}
    style={{ display: 'block', flex: 'none' }} dangerouslySetInnerHTML={{ __html: brandMarkBody(mark, dark) }} />
}
