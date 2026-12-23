import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelLogo, brandMarkBody, groupBrandMark, modelBrandMark } from '../src/client/ModelLogo.tsx'
import { BRAND_MARKS, type BrandMarkKey } from '../src/client/model-brand/brand-svg.ts'

describe('model logos', () => {
  it('resolves a model brand by id first and then its display name', () => {
    expect(modelBrandMark('MiniMax-M4')).toBe('minimax')
    expect(modelBrandMark('hy4', 'Hy4')).toBe('tencent')
    expect(modelBrandMark('deepseek-v4.1-flash')).toBe('deepseek')
    expect(modelBrandMark('gpt-5', 'GPT 5')).toBe('openai')
    expect(modelBrandMark('unclaimed-model')).toBeNull()
  })

  it('lets a provider group reuse its recognizable model mark as its heading mark', () => {
    expect(groupBrandMark({ id: 'tencent-tokenhub', name: 'Tencent', models: [{ id: 'hy4', name: 'Hy4' }] })).toBe('tencent')
    expect(groupBrandMark({ id: 'demo', name: 'Demo', models: [{ id: 'gpt-5', name: 'GPT 5' }, { id: 'alpha', name: 'Alpha' }] })).toBeNull()
    expect(groupBrandMark({ id: 'unknown-provider', name: 'Unknown', models: [{ id: 'unclaimed', name: 'Unclaimed' }] })).toBeNull()
  })

  it('renders only the matching color-scheme layer and leaves unknown models unmarked', () => {
    const light = renderToStaticMarkup(createElement(ModelLogo, { mark: 'claude' }))
    expect(light).toContain('data-model-logo="claude"')
    expect(light).toContain('dsh-mbrand-color')
    expect(light).not.toContain('dsh-mbrand-mono')
    expect(renderToStaticMarkup(createElement(ModelLogo, { mark: null }))).toBe('')

    for (const mark of Object.keys(BRAND_MARKS) as BrandMarkKey[]) {
      expect(brandMarkBody(mark, true)).toContain('dsh-mbrand-mono')
    }
    expect(brandMarkBody('claude', true)).toContain('dsh-mbrand-mono')
    expect(brandMarkBody('claude', true)).not.toContain('dsh-mbrand-color')
    expect(brandMarkBody('claude', false)).not.toContain('dsh-mbrand-mono')
    expect(brandMarkBody('tencent', true)).toBe(brandMarkBody('tencent', false))
  })
})
