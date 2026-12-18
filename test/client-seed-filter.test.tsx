import { createElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'button',
  Menu: vi.fn(({ anchor }: { anchor: ReactNode }) => anchor),
  IconChevronDownOutlineRegular: () => null,
  Checkbox: () => null,
  Input: () => null,
  Switch: () => null,
}))

import { OptimizerEffortRow, SeedModelFilterSettings } from '../src/client/seed/SeedModelFilterSettings.tsx'
import { zh } from '../src/client/seed/locales.ts'

describe('seed model filter page', () => {
  it('renders the filter page loading state and stays out of summary views', () => {
    const t = (key: string) => key
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', t }))
    expect(page).toContain('filterTitle')
    expect(page).toContain('filterIntro')
    expect(page).toContain('filterNote')
    expect(page).toContain('filterLoading')
    expect(page).toContain('seedDefaultLabel')
    expect(page).toContain('advisorDefaultLabel')
    expect(page).toContain('optimizerLabel')
    expect(page).toContain('optimizerHint')
    expect(page).toContain('readmeHideLabel')
    expect(renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'summary', t }))).toBe('')
  })
})

describe('prompt optimization reasoning effort', () => {
  const selected = { provider: 'writer', model: 'shared' }
  const efforts = [{ id: 'off', name: '关闭' }, { id: 'vendor-high', name: '深度' }]
  const props: ComponentProps<typeof OptimizerEffortRow> = {
    t: (key, params) => zh[key].replace('{name}', params?.name ?? ''), selected,
    levels: { ...selected, efforts, defaultEffort: 'off' },
    disabled: false, saving: false, failed: false, save: vi.fn(), retry: vi.fn(),
  }

  it('distinguishes the model default from a pinned level and saves the exact provider id', () => {
    const save = vi.fn()
    const html = renderToStaticMarkup(createElement(OptimizerEffortRow, { ...props, save }))
    expect(html).toContain('提示词优化思考强度: 模型默认（关闭）')
    const menu = vi.mocked(Menu).mock.calls.at(-1)![0]
    expect(menu.items).toEqual([{ id: '', label: '模型默认（关闭）' }, { id: 'off', label: '关闭' }, { id: 'vendor-high', label: '深度' }])
    expect(menu.selectedId).toBe('')
    menu.onSelect!('')
    expect(save).not.toHaveBeenCalled()
    menu.onSelect!('vendor-high')
    expect(save).toHaveBeenCalledWith({ ...selected, reasoningEffort: 'vendor-high' })
  })

  it('does not offer levels from a different provider and distinguishes retry from unsupported models', () => {
    const save = vi.fn()
    const pending = renderToStaticMarkup(createElement(OptimizerEffortRow, {
      ...props, selected: { ...selected, provider: 'another' }, save,
    }))
    expect(pending).toContain('读取中')
    expect(pending).toContain('disabled')
    vi.mocked(Menu).mock.calls.at(-1)![0].onSelect!('vendor-high')
    expect(save).not.toHaveBeenCalled()
    const unsupported = renderToStaticMarkup(createElement(OptimizerEffortRow, { ...props, levels: { ...selected, efforts: [] } }))
    expect(unsupported).toContain('不支持调整')
    expect(unsupported).toContain('disabled')
    const failure = renderToStaticMarkup(createElement(OptimizerEffortRow, { ...props, levels: null }))
    expect(failure).toContain('重试')
    expect(failure).not.toContain('不支持调整')
  })

  it('can clear a stale level even after the model loses reasoning support', () => {
    const save = vi.fn()
    const html = renderToStaticMarkup(createElement(OptimizerEffortRow, {
      ...props, selected: { ...selected, reasoningEffort: 'retired' }, levels: { ...selected, efforts: [] }, save,
    }))
    expect(html).toContain('原档位已不可用')
    expect(html).not.toContain('disabled')
    const menu = vi.mocked(Menu).mock.calls.at(-1)![0]
    expect(menu.items).toEqual([{ id: '', label: '模型默认' }])
    menu.onSelect!('')
    expect(save).toHaveBeenCalledWith(selected)
  })

  it('keeps a supported saved off level visible even when the official menu no longer offers it', () => {
    const route = { provider: 'deepseek-official', model: 'writer' }
    const html = renderToStaticMarkup(createElement(OptimizerEffortRow, {
      ...props, selected: { ...route, reasoningEffort: 'off' }, levels: { ...route, efforts, defaultEffort: 'vendor-high' },
    }))
    expect(html).toContain('提示词优化思考强度: 关闭')
    expect(html).not.toContain('原档位已不可用')
    expect(vi.mocked(Menu).mock.calls.at(-1)![0].items?.map(item => item.id)).not.toContain('off')
  })

  it('matches the native official-provider off policy and marks the saved choice', () => {
    for (const provider of ['deepseek-account', 'deepseek-official']) {
      const route = { ...selected, provider, reasoningEffort: 'vendor-high' }
      const html = renderToStaticMarkup(createElement(OptimizerEffortRow, {
        ...props, selected: route, levels: { ...route, efforts },
      }))
      expect(html).toContain('提示词优化思考强度: 深度')
      const menu = vi.mocked(Menu).mock.calls.at(-1)![0]
      expect(menu.selectedId).toBe('vendor-high')
      expect(menu.items?.map(item => item.id)).toEqual(['', 'vendor-high'])
      renderToStaticMarkup(createElement(OptimizerEffortRow, { ...props, selected: route, levels: { ...route, efforts, defaultEffort: 'off' } }))
      expect(vi.mocked(Menu).mock.calls.at(-1)![0].items?.map(item => item.id)).toContain('off')
    }
  })
})
