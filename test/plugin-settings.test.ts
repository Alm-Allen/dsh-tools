import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ADVISOR_DEFAULT_ENABLED_FIELD,
  DEFAULT_ADVISOR_DEFAULT_ENABLED,
  DEFAULT_REASONING_SEED,
  README_HIDE_CSS,
  REASONING_SEED_FIELD,
  installPluginReadmeVisibility,
  readConfigBoolean,
  readHidePluginReadme,
  type ConfigFormLike,
} from '../src/client/plugin-settings.ts'

afterEach(() => { vi.unstubAllGlobals() })

function form(value: Record<string, unknown> | undefined, writable = true): ConfigFormLike<Record<string, unknown>> {
  return {
    getSnapshot: () => ({ status: 'ready', value, writable }),
    subscribe: () => () => undefined,
    set: async () => true,
    unset: async () => true,
  }
}

describe('plugin page document visibility', () => {
  it('defaults to hiding the document and follows an explicit off value', () => {
    expect(readHidePluginReadme()).toBe(true)
    expect(readHidePluginReadme(form(undefined))).toBe(true)
    expect(readHidePluginReadme(form({ hidePluginReadme: true }))).toBe(true)
    expect(readHidePluginReadme(form({ hidePluginReadme: false }))).toBe(false)
  })

  it('covers every plugin detail page', () => {
    expect(README_HIDE_CSS).toBe('[data-plugin-detail] [data-detail-document] { display: none !important; }')
  })

  it('reads the default switches with off fallbacks', () => {
    expect(readConfigBoolean(undefined, REASONING_SEED_FIELD, DEFAULT_REASONING_SEED)).toBe(false)
    expect(readConfigBoolean(form({ reasoningSeed: true }), REASONING_SEED_FIELD, DEFAULT_REASONING_SEED)).toBe(true)
    expect(readConfigBoolean(form({ advisorDefaultEnabled: true }), ADVISOR_DEFAULT_ENABLED_FIELD, DEFAULT_ADVISOR_DEFAULT_ENABLED)).toBe(true)
    expect(readConfigBoolean(form({}), ADVISOR_DEFAULT_ENABLED_FIELD, DEFAULT_ADVISOR_DEFAULT_ENABLED)).toBe(false)
  })

  it('inserts the style by default and follows the shared form', () => {
    const attached = new Set<object>()
    const style = {
      id: '',
      dataset: {} as Record<string, string>,
      textContent: '',
      isConnected: false,
      remove(): void { this.isConnected = false; attached.delete(this) },
    }
    vi.stubGlobal('document', {
      createElement: () => style,
      head: { appendChild: (element: typeof style) => { element.isConnected = true; attached.add(element) } },
    })
    let value: Record<string, unknown> | undefined = { hidePluginReadme: true }
    let notify = (): void => undefined
    const form: ConfigFormLike<Record<string, unknown>> = {
      getSnapshot: () => ({ status: 'ready', value, writable: true }),
      subscribe: (listener) => { notify = listener; return () => undefined },
      set: async () => true,
      unset: async () => true,
    }
    const dispose = installPluginReadmeVisibility(form)
    expect(attached.has(style)).toBe(true)
    value = { hidePluginReadme: false }
    notify()
    expect(attached.has(style)).toBe(false)
    value = { hidePluginReadme: true }
    notify()
    expect(attached.has(style)).toBe(true)
    dispose()
    expect(attached.has(style)).toBe(false)
  })
})
