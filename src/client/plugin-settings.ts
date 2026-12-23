import { PACKAGE_ID } from '../compat.ts'

/** The Host row id whose Config schema owns this bundle's settings. */
export const TOOLBOX_ENTRY_ID = 'dsh-tools'
export const HIDE_PLUGIN_README_FIELD = 'hidePluginReadme'
export const DEFAULT_HIDE_PLUGIN_README = true
export const REASONING_SEED_FIELD = 'reasoningSeed'
export const DEFAULT_REASONING_SEED = false
export const ADVISOR_DEFAULT_ENABLED_FIELD = 'advisorDefaultEnabled'
export const DEFAULT_ADVISOR_DEFAULT_ENABLED = false
export const AUTO_COMPACTION_FIELD = 'autoCompaction'
export const DEFAULT_AUTO_COMPACTION = false

export interface ConfigFormSnapshotLike<T> {
  readonly status?: 'loading' | 'ready' | 'unavailable'
  readonly value?: T
  readonly user?: unknown
  readonly writable?: boolean
  readonly revision?: number
}

/** The subset of the platform's shared ConfigForm this bundle reads and writes. */
export interface ConfigFormLike<T> {
  getSnapshot(): ConfigFormSnapshotLike<T>
  subscribe(listener: () => void): () => void
  set(field: string, value: unknown): Promise<boolean>
  unset(field: string): Promise<boolean>
  mutate?(ops: readonly { readonly op: 'set' | 'unset'; readonly path: readonly string[]; readonly value?: unknown }[]): Promise<boolean>
}

type ToolboxConfig = Record<string, unknown>

/** Every bundle page under the Plugins page draws its document as `section[data-detail-document]`. */
export const README_HIDE_CSS = '[data-plugin-detail] [data-detail-document] { display: none !important; }'
const README_HIDE_STYLE_ID = 'dsh-tools-hide-plugin-readme'

/** Read one boolean setting from a shared form; absent, loading, or broken stays on the shipped default. */
export function readConfigBoolean(form: ConfigFormLike<ToolboxConfig> | undefined, field: string, fallback: boolean): boolean {
  try {
    const value = form?.getSnapshot().value?.[field]
    return typeof value === 'boolean' ? value : fallback
  } catch {
    return fallback
  }
}

/** Read the switch from a shared form; absent, loading, or broken stays on the shipped default. */
export function readHidePluginReadme(form?: ConfigFormLike<ToolboxConfig>): boolean {
  return readConfigBoolean(form, HIDE_PLUGIN_README_FIELD, DEFAULT_HIDE_PLUGIN_README)
}

/**
 * Hide every plugin page's README/detail document while the switch is on. The
 * rule stays inside plugin detail pages and leaves other Markdown surfaces alone.
 */
export function installPluginReadmeVisibility(form?: ConfigFormLike<ToolboxConfig>): () => void {
  const style = document.createElement('style')
  style.id = README_HIDE_STYLE_ID
  style.dataset.plugin = PACKAGE_ID
  style.textContent = README_HIDE_CSS
  const sync = (): void => {
    if (readHidePluginReadme(form)) {
      if (!style.isConnected) document.head.appendChild(style)
    } else {
      style.remove()
    }
  }
  sync()
  let unsubscribe: (() => void) | undefined
  try {
    unsubscribe = form?.subscribe(sync)
  } catch {
    // A broken form leaves the shipped default in place.
  }
  return () => {
    unsubscribe?.()
    style.remove()
  }
}
