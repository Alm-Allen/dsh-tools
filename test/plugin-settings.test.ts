import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  README_HIDE_CSS,
  installPluginReadmeVisibility,
  readHidePluginReadme,
  type ConfigFormLike,
} from '../src/client/plugin-settings.ts'

afterEach(() => { vi.unstubAllGlobals() })

function form(value: Record<string, unknown> | undefined, writable = true): ConfigFormLike<Record<string, unknown>> {
  return {
    getSnapshot: () => ({ status: 'ready', value, writable }),
    subscribe: () => () => undefined,
    set: async () => true,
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
