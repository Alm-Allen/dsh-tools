import { createElement, Fragment, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isSeedModelFiltered } from '../src/shared/seed-contracts.ts'
import {
  getSeedDisabledModelsSnapshot,
  setSeedDisabledModels,
} from '../src/client/seed/model-filter-store.ts'
import type { SeedDirectoryStore, SeedMenuSwitchProps } from '../src/client/seed/SeedMenuSwitch.tsx'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconInfoOutlineRegular: () => null,
  Switch: ({ checked }: { checked: boolean }) => createElement('span', { 'data-seed-switch': '', 'data-checked': String(checked) }),
  Tooltip: ({ children }: { children: ReactNode }) => children,
}))

interface HookCell {
  value?: unknown
  deps?: readonly unknown[]
  cleanup?: () => void
  unsubscribe?: () => void
  subscribe?: unknown
  setValue?: (next: unknown) => void
}

// 极简 Hook 运行时：让组件在无 jsdom 环境下保持挂载，能真实触发订阅回调并更新状态
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  let cells: HookCell[] = []
  let cursor = 0
  let effects: Array<() => void> = []
  let pendingRender: (() => void) | undefined
  let scheduled = false
  const sameDeps = (left?: readonly unknown[], right?: readonly unknown[]): boolean =>
    left !== undefined && right !== undefined && left.length === right.length && left.every((item, index) => Object.is(item, right[index]))

  const schedule = (): void => {
    if (pendingRender === undefined || scheduled) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; pendingRender?.() })
  }

  const renderOnce = (component: () => unknown): unknown => {
    cursor = 0
    effects = []
    const output = component()
    const batch = effects
    effects = []
    for (const effect of batch) effect()
    return output
  }

  return {
    ...react,
    useState<T>(initial: T | (() => T)) {
      const index = cursor++
      let cell = cells[index]
      if (cell === undefined) {
        cell = { value: typeof initial === 'function' ? (initial as () => T)() : initial }
        const target = cell
        cell.setValue = (next) => {
          const resolved = typeof next === 'function' ? (next as (prev: T) => T)(target.value as T) : next as T
          if (Object.is(resolved, target.value)) return
          target.value = resolved
          schedule()
        }
        cells[index] = cell
      }
      return [cell.value as T, cell.setValue as (next: unknown) => void]
    },
    useRef<T>(initial: T) {
      const index = cursor++
      if (cells[index] === undefined) cells[index] = { value: { current: initial } }
      return cells[index]!.value as { current: T }
    },
    useCallback<T>(fn: T, deps: readonly unknown[]): T {
      const index = cursor++
      const cell = cells[index]
      if (cell !== undefined && sameDeps(cell.deps, deps)) return cell.value as T
      cells[index] = { value: fn, deps }
      return fn
    },
    useEffect(effect: () => undefined | (() => void), deps?: readonly unknown[]) {
      const index = cursor++
      const previous = cells[index]
      if (previous !== undefined && sameDeps(previous.deps, deps)) return
      const next: HookCell = { deps }
      cells[index] = next
      effects.push(() => {
        previous?.cleanup?.()
        const cleanup = effect()
        next.cleanup = typeof cleanup === 'function' ? cleanup : undefined
      })
    },
    useSyncExternalStore<T>(subscribe: (onStoreChange: () => void) => () => void, getSnapshot: () => T): T {
      const index = cursor++
      let cell = cells[index]
      if (cell === undefined || cell.subscribe !== subscribe) {
        cell?.unsubscribe?.()
        cell = { value: getSnapshot(), subscribe }
        const target = cell
        target.unsubscribe = subscribe(() => {
          target.value = getSnapshot()
          schedule()
        })
        cells[index] = cell
      }
      cell.value = getSnapshot()
      return cell.value as T
    },
    __mount(component: () => unknown) {
      pendingRender = () => { void renderOnce(component) }
      let output = renderOnce(component)
      pendingRender = () => { output = renderOnce(component) }
      return {
        refresh: () => { output = renderOnce(component) },
        html: () => {
          output = renderOnce(component)
          return output === null ? '' : renderToStaticMarkup(createElement(Fragment, null, output as ReactNode))
        },
        unmount: () => {
          pendingRender = undefined
          for (const cell of cells) { cell.cleanup?.(); cell.unsubscribe?.() }
          cells = []
        },
      }
    },
  }
})

import * as ReactModule from 'react'
import { SeedMenuSwitch } from '../src/client/seed/SeedMenuSwitch.tsx'

type Mounted = { refresh: () => void; html: () => string; unmount: () => void }

function mountSwitch(directory: SeedDirectoryStore, sessionId = 'session-seed-menu'): Mounted {
  const { __mount } = ReactModule as unknown as { __mount: (component: () => unknown) => Mounted }
  const props: SeedMenuSwitchProps = {
    t: (key: string) => key,
    sessionId,
    locked: false,
    directory,
    load: () => undefined,
  }
  return __mount(() => SeedMenuSwitch(props))
}

function createDirectory(currentModel: string | null) {
  let current = currentModel === null ? null : { provider: 'demo', model: currentModel }
  const listeners = new Set<() => void>()
  const directory: SeedDirectoryStore = {
    subscribe: (callback) => { listeners.add(callback); return () => { listeners.delete(callback) } },
    getSnapshot: () => ({
      current, routable: true, groups: [], failures: [], status: 'ready', pending: null, error: null,
    }),
  }
  return {
    directory,
    setModel: (model: string | null) => {
      current = model === null ? null : { provider: 'demo', model }
      for (const listener of listeners) listener()
    },
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('seed model menu switch', () => {
  beforeEach(() => {
    setSeedDisabledModels([])
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, value: { enabled: true, defaultEnabled: false, disabledModelIds: [] } }),
    })))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows loading instead of a false switch before the first state read', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const mounted = mountSwitch(createDirectory('alpha').directory, 'pending-seed-session')
    const markup = mounted.html()
    expect(markup).toContain('seedLoading')
    expect(markup).toContain('aria-busy="true"')
    expect(markup).not.toContain('data-seed-switch')
    mounted.unmount()
  })

  it('hides the row for GPT and disabled models, then restores it live when switching or unfiltering', async () => {
    setSeedDisabledModels(['manual-off'])
    const source = createDirectory('kimi-k3')
    const mounted = mountSwitch(source.directory, 'live-filter-session')
    await flush()
    expect(mounted.html()).toContain('data-seed-switch')

    source.setModel('gpt-5-codex')
    expect(mounted.html()).toBe('')

    source.setModel('custom-GpT-alias')
    expect(mounted.html()).toBe('')

    source.setModel('manual-off')
    expect(mounted.html()).toBe('')

    source.setModel('kimi-k3')
    expect(mounted.html()).toContain('data-seed-switch')

    setSeedDisabledModels(['kimi-k3'])
    expect(mounted.html()).toBe('')

    setSeedDisabledModels([])
    expect(mounted.html()).toContain('data-seed-switch')
    mounted.unmount()
  })

  it('uses the shared model filter rule for built-in exclusions and saved disabled ids', () => {
    expect(isSeedModelFiltered('kimi-k3', new Set(['alpha']))).toBe(false)
    expect(isSeedModelFiltered('GPT-5', new Set(['alpha']))).toBe(true)
    expect(isSeedModelFiltered('alpha', new Set(['alpha']))).toBe(true)
    expect(isSeedModelFiltered(undefined, new Set(['alpha']))).toBe(false)
  })

  it('keeps the shared snapshot reference when saving an unchanged disabled set', () => {
    setSeedDisabledModels(['alpha', 'beta'])
    const saved = getSeedDisabledModelsSnapshot()
    setSeedDisabledModels(['beta', 'alpha'])
    expect(getSeedDisabledModelsSnapshot()).toBe(saved)
  })
})
