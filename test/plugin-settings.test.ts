import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ADVISOR_DEFAULT_ENABLED_FIELD,
  DEFAULT_ADVISOR_DEFAULT_ENABLED,
  DEFAULT_REASONING_SEED,
  PLUGIN_DETAIL_LAYOUT_CSS,
  installPluginDetailLayout,
  REASONING_SEED_FIELD,
  readConfigBoolean,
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

describe('plugin page layout and shared settings', () => {
  it('leaves plugin descriptions visible', () => {
    expect(PLUGIN_DETAIL_LAYOUT_CSS).not.toContain('data-detail-document')
  })

  it('moves the nested version rail without relying on a hashed container name', () => {
    expect(PLUGIN_DETAIL_LAYOUT_CSS).not.toContain('@container')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('[data-plugin-detail]:has(> div:not([data-compact="true"]) > [data-package-info]) { display: flex; flex-direction: column; }')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('[data-plugin-detail] > div:not([data-compact="true"]):has(> [data-package-info]) { display: contents; }')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('[data-plugin-detail] > div:not([data-compact="true"]) > [data-package-info]:not([hidden]) { order: -1;')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('[data-plugin-detail] > div:not([data-compact="true"]) > [data-package-info]:not([hidden]) > section > dl {')
  })

  it('renders the moved version rail as a flat metadata band aligned with the detail header', () => {
    expect(PLUGIN_DETAIL_LAYOUT_CSS).not.toContain('--dsw-alias-settings-card-fill')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).not.toContain('border-radius')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('border-top: 0.5px solid var(--dsw-alias-border-l3)')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('> section { display: flex; align-items: flex-start; gap: 28px; width: 100%; }')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('> section > dl > div { display: flex; flex-direction: row; align-items: baseline; gap: 6px; min-width: 0; }')
    expect(PLUGIN_DETAIL_LAYOUT_CSS).toContain('> [data-tabs] { margin-top: 24px; }')
  })

  it('installs and removes the detail layout style', () => {
    const style = { id: '', dataset: {} as Record<string, string>, textContent: '', remove: vi.fn() }
    vi.stubGlobal('document', { createElement: () => style, head: { appendChild: vi.fn() } })
    const dispose = installPluginDetailLayout()
    expect(style.id).toBe('dsh-tools-plugin-detail-layout')
    expect(style.textContent).toBe(PLUGIN_DETAIL_LAYOUT_CSS)
    dispose()
    expect(style.remove).toHaveBeenCalledTimes(1)
  })

  it('reads the default switches with off fallbacks', () => {
    expect(readConfigBoolean(undefined, REASONING_SEED_FIELD, DEFAULT_REASONING_SEED)).toBe(false)
    expect(readConfigBoolean(form({ reasoningSeed: true }), REASONING_SEED_FIELD, DEFAULT_REASONING_SEED)).toBe(true)
    expect(readConfigBoolean(form({ advisorDefaultEnabled: true }), ADVISOR_DEFAULT_ENABLED_FIELD, DEFAULT_ADVISOR_DEFAULT_ENABLED)).toBe(true)
    expect(readConfigBoolean(form({}), ADVISOR_DEFAULT_ENABLED_FIELD, DEFAULT_ADVISOR_DEFAULT_ENABLED)).toBe(false)
  })
})
