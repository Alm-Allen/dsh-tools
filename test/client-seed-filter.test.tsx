import { createElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Menu, Modal, SegmentedControl, SegmentedTabs, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'button',
  Menu: vi.fn(({ anchor }: { anchor: ReactNode }) => anchor),
  IconChevronDownOutlineRegular: () => null,
  IconCloseOutlineRegular: () => null,
  IconInfoOutlineRegular: () => null,
  IconSearchOutlineRegular: () => null,
  Checkbox: () => null,
  Input: () => null,
  Modal: vi.fn(({ children, footer, open }: { children?: ReactNode; footer?: ReactNode; open: boolean }) => open ? createElement('div', { 'data-modal': '' }, children, footer) : null),
  Switch: vi.fn(() => null),
  SegmentedControl: vi.fn(() => null),
  SegmentedTabs: vi.fn(({ items }: { items: readonly { value: string; label: string }[] }) => createElement('div', null, items.map(item => item.label).join(' '))),
  Tag: 'span',
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))

import { matchingGroups, ModelEffortRow, SeedModelFilterSettings, seedModelGroups } from '../src/client/seed/SeedModelFilterSettings.tsx'
import { memoryModelClearOps, memoryModelWriteOps } from '../src/client/seed/MemoryModelSettings.tsx'
import { zh } from '../src/client/seed/locales.ts'
import { OPTIMIZER_FIELD } from '../src/shared/prompt-optimizer.ts'

describe('seed model filter page', () => {
  it('精简思考去掉 GPT 和空分组，保留优化器使用的完整目录', () => {
    const gpt = { id: 'myGpT-mini', name: 'Writer' }
    const other = { id: 'deepseek', name: 'DeepSeek' }
    const groups = [
      { id: 'only', name: 'Only', models: [gpt] },
      { id: 'mixed', name: 'Mixed', models: [gpt, other] },
    ]
    expect(seedModelGroups(groups)).toEqual([{ id: 'mixed', name: 'Mixed', models: [other] }])
    expect(groups.map(group => group.models)).toEqual([[gpt], [gpt, other]])
  })

  it('搜索按供应商或模型筛选，批量操作不包含其他模型或 GPT', () => {
    const alpha = { id: 'alpha', name: 'Alpha' }
    const beta = { id: 'beta', name: 'Beta' }
    const groups = seedModelGroups([{ id: 'vendor', name: 'Demo', models: [alpha, beta, { id: 'GPT', name: 'Alpha' }] }])
    expect(matchingGroups(groups, 'ALPHA')[0]?.models).toEqual([alpha])
    expect(matchingGroups(groups, ' Demo ')[0]?.models).toEqual([alpha, beta])
    expect(matchingGroups(groups, 'GPT')).toEqual([])
  })

  it('显式覆盖即使与默认值相同也可重置，继承的字段不显示重置', () => {
    const configForm = {
      getSnapshot: () => ({ status: 'ready' as const, writable: true, user: { reasoningSeed: false }, value: { reasoningSeed: false, advisorDefaultEnabled: false } }),
      subscribe: () => () => {}, set: vi.fn(), unset: vi.fn(),
    }
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, {
      view: 'page', configForm, t: (key, params) => zh[key].replace('{label}', params?.label ?? ''),
    }))
    expect(page.match(/已覆盖/g)).toHaveLength(1)
    expect(page).toContain('重置默认开启精简思考')
    expect(page).not.toContain('重置默认开启顾问')
    expect(page.indexOf('生效模型范围')).toBeLessThan(page.indexOf('默认开启顾问'))
  })

  it('提示词优化模型被显式覆盖时显示已覆盖标签', () => {
    const configForm = {
      getSnapshot: () => ({ status: 'ready' as const, writable: true, user: { [OPTIMIZER_FIELD]: { provider: 'writer', model: 'shared' } } }),
      subscribe: () => () => {}, set: vi.fn(), unset: vi.fn(),
    }
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
    expect(page.match(/已覆盖/g)).toHaveLength(1)
  })

  it('记忆模型单独读取供应商和模型，重置不影响提示词优化', () => {
    const promptOptimizer = { provider: 'writer', model: 'shared' }
    const memoryModelRoute = { provider: 'reader', model: 'shared' }
    for (const route of [memoryModelRoute, undefined]) {
      vi.mocked(Menu).mockClear()
      const configForm = {
        getSnapshot: () => ({ status: 'ready' as const, writable: true, user: route ? { memoryModelRoute: route } : {}, value: { promptOptimizer, memoryModelRoute: route } }),
        subscribe: () => () => {}, set: vi.fn(), unset: vi.fn(),
      }
      const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, {
        view: 'page', configForm, t: (key, params) => zh[key].replace('{label}', params?.label ?? ''),
      }))
      expect(page).toContain(zh.memoryModelLabel)
      expect(page.includes(zh.configResetLabel.replace('{label}', zh.memoryModelLabel))).toBe(Boolean(route))
      const selections = vi.mocked(Menu).mock.calls.map(([props]) => props.selectedId)
      expect(selections).toContain(JSON.stringify(['writer', 'shared']))
      expect(selections.includes(JSON.stringify(['reader', 'shared']))).toBe(Boolean(route))
    }
  })

  it('记忆模型保存和重置同时清理旧模型字段', () => {
    const route = { provider: 'reader', model: 'shared' }
    expect(memoryModelWriteOps(route)).toEqual([
      { op: 'unset', path: ['memoryResearchModelRoute'] },
      { op: 'unset', path: ['memoryMaintenanceModelRoute'] },
      { op: 'set', path: ['memoryModelRoute'], value: route },
    ])
    expect(memoryModelClearOps().map(item => item.path[0])).toEqual(['memoryModelRoute', 'memoryResearchModelRoute', 'memoryMaintenanceModelRoute'])
  })

  it('新会话自动检索和记忆自主维护默认开启，分别写入表单', () => {
    for (const [field, label, fallback] of [['memoryResearchOnStart', zh.researchOnStartLabel, true], ['memoryMaintenanceEnabled', zh.maintenanceEnabledLabel, true]] as const) {
      for (const enabled of [undefined, !fallback]) {
        vi.mocked(Switch).mockClear()
        const configForm = {
          getSnapshot: () => ({ status: 'ready' as const, writable: true, value: { [field]: enabled } }),
          subscribe: () => () => {}, set: vi.fn().mockResolvedValue(true), unset: vi.fn(),
        }
        renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
        const toggle = vi.mocked(Switch).mock.calls.find(([props]) => props.label === label)![0]
        expect(toggle.checked).toBe(enabled ?? fallback)
        toggle.onChange!(!toggle.checked)
        expect(configForm.set).toHaveBeenCalledWith(field, !toggle.checked)
      }
    }
  })

  it('周期性记忆与工作历史提示默认开启，关闭状态通过工具箱表单写回', () => {
    for (const enabled of [undefined, false]) {
      vi.mocked(Switch).mockClear()
      const configForm = {
        getSnapshot: () => ({ status: 'ready' as const, writable: true, value: { memoryRuntimeContextEnabled: enabled } }),
        subscribe: () => () => {}, set: vi.fn().mockResolvedValue(true), unset: vi.fn(),
      }
      renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
      const toggle = vi.mocked(Switch).mock.calls.find(([props]) => props.label === zh.runtimeContextLabel)![0]
      expect(toggle.checked).toBe(enabled ?? true)
      toggle.onChange!(!toggle.checked)
      expect(configForm.set).toHaveBeenCalledWith('memoryRuntimeContextEnabled', !toggle.checked)
    }
  })

  it('自动压缩默认关闭，读取已保存的开关并通过工具箱表单写回', () => {
    const set = vi.fn().mockResolvedValue(true)
    for (const autoCompaction of [undefined, true]) {
      vi.mocked(Switch).mockClear()
      const configForm = {
        getSnapshot: () => ({ status: 'ready' as const, writable: true, value: { autoCompaction } }),
        subscribe: () => () => {}, set, unset: vi.fn(),
      }
      const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
      expect(page).toContain('/compact')
      const toggle = vi.mocked(Switch).mock.calls.find(([props]) => props.label === zh.autoCompactionLabel)![0]
      expect(toggle.checked).toBe(autoCompaction ?? false)
      expect(toggle.disabled).toBe(false)
      toggle.onChange!(!toggle.checked)
      expect(set).toHaveBeenLastCalledWith('autoCompaction', !toggle.checked)
    }
  })

  it('窗口通知保留三档，与铃铛中的会话开关分开保存', () => {
    const configForm = {
      getSnapshot: () => ({ status: 'ready' as const, writable: true, value: { windowNotifications: 'unfocused' } }),
      subscribe: () => () => {}, set: vi.fn().mockResolvedValue(true), unset: vi.fn(),
    }
    renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
    const control = vi.mocked(SegmentedControl).mock.calls.map(call => call[0]).findLast(item => item.label === zh.windowNotificationsLabel)!
    expect(control.options.map(option => option.value)).toEqual(['off', 'unfocused', 'always'])
    expect(control.value).toBe('unfocused')
    control.onChange('off')
    expect(configForm.set).toHaveBeenCalledWith('windowNotifications', 'off')
  })

  it('项目记忆设置不再显示子项目登记策略档位', () => {
    const configForm = {
      getSnapshot: () => ({ status: 'ready' as const, writable: true, value: {} }),
      subscribe: () => () => {}, set: vi.fn().mockResolvedValue(true), unset: vi.fn(),
    }
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => key }))
    expect(page).not.toContain('memoryProjectRegistrationPolicy')
    expect(page).not.toContain('registrationLabel')
    expect(page).not.toContain('groupMemoryProjects')
  })

  it('配置只读时说明禁用原因，保留独立的模型范围入口', () => {
    const configForm = {
      getSnapshot: () => ({ status: 'ready' as const, writable: false }),
      subscribe: () => () => {}, set: vi.fn(), unset: vi.fn(),
    }
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', configForm, t: key => zh[key] }))
    expect(page).toContain(zh.configReadOnly)
    expect(page).not.toContain(zh.configUnavailable)
    expect(page).toContain(zh.filterScopeLabel)
    expect(page).toContain(zh.filterExpand)
  })

  it('功能保留插件页开关，所有记忆设置合并到项目记忆面板的一张卡片', () => {
    const t = (key: string) => key
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', t, memoryT: t }))
    const tabs = vi.mocked(SegmentedTabs).mock.calls.at(-1)![0].items
    expect(tabs.map(tab => tab.value)).toEqual(['features', 'notifications', 'archived', 'memory'])
    const panels = page.split('role="tabpanel"').slice(1)
    expect(panels).toHaveLength(4)
    expect(panels[0]).toContain('readmeHideLabel')
    expect(panels[0]).not.toContain('memoryModelLabel')
    expect(panels[3]).not.toContain('readmeHideLabel')
    expect(panels[3]).toContain('memoryModelLabel')
    expect(panels[3]!.match(/groupMemorySettings/g)).toHaveLength(1)
    expect(panels[3]!.indexOf('memoryModelLabel')).toBeLessThan(panels[3]!.indexOf('researchOnStartLabel'))
    expect(panels[3]!.indexOf('researchOnStartLabel')).toBeLessThan(panels[3]!.indexOf('maintenanceEnabledLabel'))
    expect(panels[3]!.indexOf('maintenanceEnabledLabel')).toBeLessThan(panels[3]!.indexOf('runtimeContextLabel'))
    expect(panels[3]!.indexOf('runtimeContextLabel')).toBeLessThan(panels[3]!.indexOf('data-memory-manager'))
  })

  it('renders the filter page loading state and stays out of summary views', () => {
    const t = (key: string) => key
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', t }))
    expect(zh.filterIntroLabel).toBeTruthy()
    expect('filterNote' in zh).toBe(false)
    expect(page).toContain('filterScopeLabel')
    expect(page).not.toContain('filterIntro')
    expect(page).not.toContain('filterNote')
    expect(page).toContain('filterLoading')
    expect(page).toContain('seedDefaultLabel')
    expect(page).toContain('advisorDefaultLabel')
    expect(page).toContain('optimizerLabel')
    expect(page).toContain('sectionFeatures')
    expect(page).toContain('sectionNotifications')
    expect(page).toContain('sectionMemory')
    expect(page).toContain('groupPage')
    expect(page).toContain('groupMemorySettings')
    expect(page).not.toContain('groupResearch')
    expect(page).not.toContain('groupMaintenance')
    expect(page).not.toContain('runtimeContextGroup')
    expect(page).toContain('runtimeContextLabel')
    expect(page).toContain('runtimeContextHint')
    expect(page).toContain('groupOptimize')
    expect(page).toContain('groupSeed')
    expect(page).toContain('groupAdvisor')
    expect(page).toContain('groupContext')
    expect(renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'summary', t }))).toBe('')
  })

  it('把弹窗说明收进提示图标，不再常驻显示说明与 GPT 小字', () => {
    renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', t: key => zh[key] }))
    const modalProps = vi.mocked(Modal).mock.calls.at(-1)?.[0] as { description?: string; children?: ReactNode; className?: string } | undefined
    expect(modalProps?.description).toBeUndefined()
    expect(modalProps?.className).toBe('dsh-seed-scope-dialog')
    const content = renderToStaticMarkup(createElement('div', null, modalProps?.children))
    expect(content).toContain(`aria-label="${zh.filterIntroLabel}"`)
    expect(content).toContain('dsh-seed-mcl-surface')
    expect(content).toContain('dsh-seed-mcl-searchbox')
    expect(content).toContain('.dsh-seed-mcl-option{')
    expect(content).toContain('width:min(1072px')
    expect(content).not.toContain(zh.filterIntro)
    expect(content).not.toContain('ID 含 GPT 的模型自动跳过')
  })
})

describe('prompt optimization reasoning effort', () => {
  const selected = { provider: 'writer', model: 'shared' }
  const efforts = [{ id: 'off', name: '关闭' }, { id: 'vendor-high', name: '深度' }]
  const props: ComponentProps<typeof ModelEffortRow> = {
    feature: 'optimizer',
    t: (key, params) => zh[key].replace('{name}', params?.name ?? ''), selected,
    levels: { ...selected, efforts, defaultEffort: 'off' },
    disabled: false, saving: false, failed: false, save: vi.fn(), retry: vi.fn(),
  }

  it('深度检索使用自己的强度标题，并按供应商保存档位', () => {
    const save = vi.fn()
    const html = renderToStaticMarkup(createElement(ModelEffortRow, { ...props, feature: 'research', save }))
    expect(html).toContain(zh.researchEffortLabel)
    expect(html).not.toContain(zh.optimizerEffortLabel)
    vi.mocked(Menu).mock.calls.at(-1)![0].onSelect!('vendor-high')
    expect(save).toHaveBeenCalledWith({ ...selected, reasoningEffort: 'vendor-high' })
  })

  it('distinguishes the model default from a pinned level and saves the exact provider id', () => {
    const save = vi.fn()
    const html = renderToStaticMarkup(createElement(ModelEffortRow, { ...props, save }))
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
    const pending = renderToStaticMarkup(createElement(ModelEffortRow, {
      ...props, selected: { ...selected, provider: 'another' }, save,
    }))
    expect(pending).toContain('读取中')
    expect(pending).toContain('disabled')
    vi.mocked(Menu).mock.calls.at(-1)![0].onSelect!('vendor-high')
    expect(save).not.toHaveBeenCalled()
    const unsupported = renderToStaticMarkup(createElement(ModelEffortRow, { ...props, levels: { ...selected, efforts: [] } }))
    expect(unsupported).toContain('不支持调整')
    expect(unsupported).toContain('disabled')
    const failure = renderToStaticMarkup(createElement(ModelEffortRow, { ...props, levels: null }))
    expect(failure).toContain('重试')
    expect(failure).not.toContain('不支持调整')
  })

  it('can clear a stale level even after the model loses reasoning support', () => {
    const save = vi.fn()
    const html = renderToStaticMarkup(createElement(ModelEffortRow, {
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
    const html = renderToStaticMarkup(createElement(ModelEffortRow, {
      ...props, selected: { ...route, reasoningEffort: 'off' }, levels: { ...route, efforts, defaultEffort: 'vendor-high' },
    }))
    expect(html).toContain('提示词优化思考强度: 关闭')
    expect(html).not.toContain('原档位已不可用')
    expect(vi.mocked(Menu).mock.calls.at(-1)![0].items?.map(item => item.id)).not.toContain('off')
  })

  it('matches the native official-provider off policy and marks the saved choice', () => {
    for (const provider of ['deepseek-account', 'deepseek-official']) {
      const route = { ...selected, provider, reasoningEffort: 'vendor-high' }
      const html = renderToStaticMarkup(createElement(ModelEffortRow, {
        ...props, selected: route, levels: { ...route, efforts },
      }))
      expect(html).toContain('提示词优化思考强度: 深度')
      const menu = vi.mocked(Menu).mock.calls.at(-1)![0]
      expect(menu.selectedId).toBe('vendor-high')
      expect(menu.items?.map(item => item.id)).toEqual(['', 'vendor-high'])
      renderToStaticMarkup(createElement(ModelEffortRow, { ...props, selected: route, levels: { ...route, efforts, defaultEffort: 'off' } }))
      expect(vi.mocked(Menu).mock.calls.at(-1)![0].items?.map(item => item.id)).toContain('off')
    }
  })
})
