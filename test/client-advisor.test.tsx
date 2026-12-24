import { createElement, type ComponentProps, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Menu, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, disabled, onClick, ...rest }: { children?: ReactNode; disabled?: boolean; onClick?: () => void }) =>
    createElement('button', { type: 'button', disabled, onClick, 'aria-label': (rest as Record<string, unknown>)['aria-label'] as string }, children),
  IconChevronDownOutlineRegular: () => null,
  IconInfoOutlineRegular: () => 'i',
  Menu: vi.fn(({ anchor }: { anchor?: ReactNode }) => anchor ?? null),
  Switch: vi.fn(() => createElement('span', { 'data-switch': '' })),
  Tag: 'span',
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))

interface TestRuntime {
  values: unknown[]
  cursor: number
  effects: Array<() => void>
}

const rootHarness: { current: TestRuntime | null } = { current: null }

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  const sameDeps = (left?: readonly unknown[], right?: readonly unknown[]) =>
    left !== undefined && right !== undefined && left.length === right.length && left.every((v, i) => Object.is(v, right[i]))
  return {
    ...react,
    useState<T>(initial: T | (() => T)) {
      const rt = rootHarness.current
      if (!rt) return react.useState(initial)
      const index = rt.cursor++
      if (index >= rt.values.length) rt.values[index] = typeof initial === 'function' ? (initial as () => T)() : initial
      return [rt.values[index] as T, (next: unknown) => { rt.values[index] = typeof next === 'function' ? (next as (p: T) => T)(rt.values[index] as T) : next as T }] as const
    },
    useRef<T>(initial: T) {
      const rt = rootHarness.current
      if (!rt) return react.useRef(initial)
      const index = rt.cursor++
      if (index >= rt.values.length) rt.values[index] = { current: initial }
      return rt.values[index] as { current: T }
    },
    useCallback<T>(fn: T, deps: readonly unknown[]): T {
      const rt = rootHarness.current
      if (!rt) return react.useCallback(fn, deps)
      const index = rt.cursor++
      const prev = rt.values[index] as { fn: T; deps: readonly unknown[] } | undefined
      if (prev && sameDeps(prev.deps, deps)) return prev.fn
      const next = { fn, deps }
      rt.values[index] = next
      return fn
    },
    useEffect(effect: () => undefined | (() => void), deps?: readonly unknown[]) {
      const rt = rootHarness.current
      if (!rt) { react.useEffect(effect, deps); return }
      const index = rt.cursor++
      const prev = rt.values[index] as { deps?: readonly unknown[] } | undefined
      if (prev && sameDeps(prev.deps, deps)) return
      rt.values[index] = { deps }
      rt.effects.push(() => { effect() })
    },
    useSyncExternalStore<T>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T, getServerSnapshot?: () => T): T {
      if (!rootHarness.current) return react.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot ?? getSnapshot)
      rootHarness.current.cursor++
      return getSnapshot()
    },
  }
})

import * as React from 'react'
import { AdvisorMenuSwitch, advisorApi, type AdvisorApi } from '../src/client/advisor/AdvisorMenuSwitch.tsx'
import { EffortRouteMenu, ModelRouteMenu, matchingModelGroups } from '../src/client/ModelRoutePicker.tsx'
import { AdvisorModelSettings, advisorModelClearOps, advisorModelWriteOps, clearAdvisorRoute, writeAdvisorRoute } from '../src/client/advisor/AdvisorModelSettings.tsx'
import { zh } from '../src/client/seed/locales.ts'
import { ADVISOR_STATE_PATH, type AdvisorStateDto } from '../src/shared/advisor-contracts.ts'
import type { ConfigFormLike } from '../src/client/plugin-settings.ts'
import type { OptimizerEfforts, OptimizerModel } from '../src/shared/prompt-optimizer.ts'

const t = (key: keyof typeof zh, params?: Record<string, string>) =>
  Object.entries(params ?? {}).reduce((text, [k, v]) => text.replaceAll(`{${k}}`, v), zh[key])

/** 只拦截被测根组件这一次调用的 Hook；返回的 React 树交给真实 React DOM 渲染子组件 */
function harness<P>(render: (props: P) => React.JSX.Element, initialProps: P) {
  const rt: TestRuntime = { values: [], cursor: 0, effects: [] }
  let props = initialProps
  const draw = () => {
    rt.cursor = 0
    rt.effects = []
    rootHarness.current = rt
    let tree: React.JSX.Element
    try { tree = render(props) } finally { rootHarness.current = null }
    for (const effect of rt.effects) effect()
    rt.effects = []
    return renderToStaticMarkup(tree)
  }
  return {
    draw,
    setState: (index: number, value: unknown) => { rt.values[index] = value; return draw() },
    setProps: (next: P) => { props = next; return draw() },
  }
}

function advisorState(sessionId: string, enabled: boolean): AdvisorStateDto {
  return { sessionId, enabled, selection: enabled ? { provider: 'demo', model: 'advisor' } : null, limits: { timeoutMs: 540000, maxRetries: 1 }, consultations: [], activeConsultation: null }
}

describe('AdvisorMenuSwitch', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('renders a switch row without a detail pane or summary chevron and toggles only this session', async () => {
    const write = vi.fn(async (sessionId: string, patch: { enabled?: boolean }) => advisorState(sessionId, patch.enabled === true))
    const api: AdvisorApi = { read: async (id) => advisorState(id, false), write }
    const view = harness(p => AdvisorMenuSwitch(p), { sessionId: 'advisor-harness-session', locked: false, t: key => key, api } as never)
    const markup = view.draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    view.draw()
    expect(markup).not.toContain('data-model-menu-pane')
    expect(markup).toContain('data-switch')
    // Switch 是叶子组件，真实 React 渲染不触碰被 mock 的根 useState；直接通过 mock.calls 拿 onChange
    const toggle = vi.mocked(Switch).mock.calls.at(-1)![0]
    expect(toggle.checked).toBe(false)
    toggle.onChange!(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(write).toHaveBeenCalledWith('advisor-harness-session', { enabled: true })
    expect(write).toHaveBeenCalledTimes(1)
    expect(view.setState(0, advisorState('advisor-harness-session', true))).toContain('data-switch')
    expect(vi.mocked(Switch).mock.calls.at(-1)![0].checked).toBe(true)
  })

  it('disables the advisor switch while the main and advisor models normalize to the same model, then restores it', async () => {
    const sessionId = 'advisor-same-model-session'
    const state: AdvisorStateDto = {
      sessionId, enabled: true, selection: { provider: 'advisor-provider', model: 'claude-sonnet-4-5' },
      limits: { timeoutMs: 540000, maxRetries: 1 }, consultations: [], activeConsultation: null,
    }
    const write = vi.fn(async (id: string, patch: { enabled?: boolean }) => advisorState(id, patch.enabled === true))
    const api: AdvisorApi = { read: async () => state, write }
    let current = { provider: 'main-provider', model: 'Claude_4.5_Sonnet_20250929' }
    const directory = { getSnapshot: () => ({ current }), subscribe: () => () => undefined }
    const load = vi.fn()
    const view = harness(p => AdvisorMenuSwitch(p), { sessionId, locked: false, t: (key: string) => key, api, directory, load } as never)
    view.draw()
    await new Promise(resolve => setTimeout(resolve, 0))
    const blocked = view.draw()
    expect(blocked).toContain('sameModelDisabled')
    let toggle = vi.mocked(Switch).mock.calls.at(-1)![0]
    expect(toggle.checked).toBe(false)
    expect(toggle.disabled).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    toggle.onChange?.(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(write).not.toHaveBeenCalled()
    current = { provider: 'main-provider', model: 'gpt-5.1' }
    view.draw()
    toggle = vi.mocked(Switch).mock.calls.at(-1)![0]
    expect(toggle.checked).toBe(true)
    expect(toggle.disabled).toBe(false)
    toggle.onChange?.(true)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(write).toHaveBeenCalledWith(sessionId, { enabled: false })
  })

  it('posts only sessionId and enabled to the state route', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, value: advisorState('s1', true) }) }))
    vi.stubGlobal('fetch', fetchMock)
    await advisorApi.write('s1', { enabled: true })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(fetchMock.mock.calls[0]![0]).toBe(ADVISOR_STATE_PATH)
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ sessionId: 's1', enabled: true })
  })
})

describe('ModelRouteMenu and EffortRouteMenu', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks() })

  it('includes GPT models in search results and passes provider and model on selection', () => {
    const groups = [
      { id: 'demo', name: 'Demo', models: [{ id: 'gpt-5', name: 'GPT 5' }, { id: 'alpha', name: 'Alpha' }] },
    ]
    expect(matchingModelGroups(groups, 'GPT')).toHaveLength(1)
    expect(matchingModelGroups(groups, 'alpha')).toHaveLength(1)
    expect(matchingModelGroups(groups, 'missing')).toHaveLength(0)

    const onSelect = vi.fn()
    const view = harness(p => ModelRouteMenu(p), {
      t, label: 'Demo / GPT 5', groups, selected: { provider: 'demo', model: 'gpt-5' }, disabled: false, saving: false, onSelect,
    } satisfies ComponentProps<typeof ModelRouteMenu>)
    view.setState(0, true)
    const menu = vi.mocked(Menu).mock.calls.at(-1)![0]
    expect(menu.open).toBe(true)
    expect(menu.items.map(item => item.id)).toEqual(['provider:demo', JSON.stringify(['demo', 'gpt-5']), JSON.stringify(['demo', 'alpha'])])
    expect(menu.selectedId).toBe(JSON.stringify(['demo', 'gpt-5']))
    expect(menu.search?.clearLabel).toBe(zh.filterClearSearch)
    const gptItem = menu.items.find(item => item.id === JSON.stringify(['demo', 'gpt-5'])) as { icon?: ReactNode }
    const alphaItem = menu.items.find(item => item.id === JSON.stringify(['demo', 'alpha'])) as { icon?: ReactNode }
    expect(renderToStaticMarkup(gptItem.icon)).toContain('data-model-logo="openai"')
    expect(alphaItem.icon).toBeUndefined()
    expect(renderToStaticMarkup(menu.anchor)).toContain('data-model-logo="openai"')
    menu.onSelect?.(JSON.stringify(['demo', 'alpha']))
    expect(onSelect).toHaveBeenCalledWith({ provider: 'demo', model: 'alpha' })
  })

  it('renders effort choices with model default and skips unchanged or closed selections', () => {
    const onSave = vi.fn()
    const props: ComponentProps<typeof EffortRouteMenu> = {
      t, label: '思考强度', selected: { provider: 'writer', model: 'shared', reasoningEffort: 'off' },
      levels: { provider: 'writer', model: 'shared', defaultEffort: 'off', efforts: [{ id: 'off', name: '关闭' }, { id: 'vendor-high', name: '深度' }] },
      disabled: false, saving: false, onSave,
    }
    const view = harness(p => EffortRouteMenu(p), props)
    view.draw()
    let menu = vi.mocked(Menu).mock.calls.at(-1)![0]
    expect(menu.selectedId).toBe('off')
    expect(menu.items.map(item => item.label)).toEqual(['模型默认（关闭）', '关闭', '深度'])
    view.setState(0, true)
    menu = vi.mocked(Menu).mock.calls.at(-1)![0]
    menu.onSelect?.('vendor-high')
    expect(onSave).toHaveBeenCalledWith({ provider: 'writer', model: 'shared', reasoningEffort: 'vendor-high' })
    onSave.mockClear()
    menu.onSelect?.('')
    expect(onSave).toHaveBeenCalledWith({ provider: 'writer', model: 'shared' })
    onSave.mockClear()
    view.setState(0, false)
    const closed = vi.mocked(Menu).mock.calls.at(-1)![0]
    expect(closed.open).toBe(false)
    const onLockedSave = vi.fn()
    const lockedView = harness(p => EffortRouteMenu(p), { ...props, disabled: true, onSave: onLockedSave })
    lockedView.draw()
    vi.mocked(Menu).mock.calls.at(-1)![0].onSelect?.('vendor-high')
    expect(onLockedSave).not.toHaveBeenCalled()
  })
})

describe('AdvisorModelSettings in plugin page', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals() })

  function formWith(value: Record<string, unknown>, user?: Record<string, unknown>) {
    const mutate = vi.fn(async () => true)
    const form: ConfigFormLike<Record<string, unknown>> = {
      getSnapshot: () => ({ status: 'ready', writable: true, value, user }),
      subscribe: () => () => undefined,
      set: vi.fn(async () => true),
      unset: vi.fn(async () => true),
      mutate,
    }
    return { form, mutate }
  }

  it('renders model and effort rows and writes advisorModelRoute atomically', async () => {
    const { form, mutate } = formWith(
      { advisorModelRoute: { provider: 'demo', model: 'gpt-5' } },
      { advisorModelRoute: { provider: 'demo', model: 'gpt-5' } },
    )
    const groups = [{ id: 'demo', name: 'Demo', models: [{ id: 'gpt-5', name: 'GPT 5' }] }]
    const html = renderToStaticMarkup(createElement(AdvisorModelSettings, { t, configForm: form, groups, loading: false, loadFailed: false }))
    expect(html).toContain('顾问模型')
    expect(html).toContain('顾问思考强度')
    expect(html).toContain('Demo / GPT 5')
    expect(html).toContain('已覆盖')
    expect(html).toContain('aria-label="重置顾问模型"')

    expect(await writeAdvisorRoute(form, { provider: 'demo', model: 'other' })).toBe(true)
    expect(mutate).toHaveBeenCalledWith(advisorModelWriteOps({ provider: 'demo', model: 'other' }))
  })

  it('reads legacy split config for display and clears legacy keys on reset', async () => {
    const { form, mutate } = formWith(
      { advisorModel: 'alpha', advisorProvider: 'demo', advisorReasoningEffort: 'high' },
      { advisorModel: 'alpha' },
    )
    const groups = [{ id: 'demo', name: 'Demo', models: [{ id: 'alpha', name: 'Alpha' }] }]
    const html = renderToStaticMarkup(createElement(AdvisorModelSettings, { t, configForm: form, groups, loading: false, loadFailed: false }))
    expect(html).toContain('Demo / Alpha')

    expect(await clearAdvisorRoute(form)).toBe(true)
    expect(mutate).toHaveBeenCalledWith(advisorModelClearOps())
    expect(advisorModelClearOps().map(op => op.path[0])).toEqual(['advisorModelRoute', 'advisorModel', 'advisorProvider', 'advisorReasoningEffort'])
  })
})
