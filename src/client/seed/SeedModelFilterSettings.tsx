import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  Button, Modal, SegmentedControl, SegmentedTabs, Switch, Tag, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { MEMORY_MAINTENANCE_MODEL_FIELD, MEMORY_RESEARCH_MODEL_FIELD } from '../../shared/memory-contracts.ts'
import { OPTIMIZER_FIELD, OPTIMIZER_PATH, optimizerModelOf, type OptimizerEfforts, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import {
  isExcludedSeedModel, REASONING_SEED_MODELS_PATH,
  type ReasoningSeedModelFilterDto, type ReasoningSeedProviderGroupDto,
} from '../../shared/seed-contracts.ts'
import type { SeedLocaleKey } from './locales.ts'
import type { ArchivedSessionsLocaleKey } from '../archived-sessions/locales.ts'
import type { MemoryLocaleKey } from '../memory/locales.ts'
import { ArchivedSessionsTab } from '../archived-sessions/ArchivedSessionsTab.tsx'
import { MemoryManager } from '../memory/MemoryManager.tsx'
import { AdvisorModelSettings } from '../advisor/AdvisorModelSettings.tsx'
import { setSeedDisabledModels } from './model-filter-store.ts'
import { EffortRouteMenu, ModelRouteMenu, matchingModelGroups, useModelEfforts } from '../ModelRoutePicker.tsx'
import { ModelLogo, groupBrandMark, modelBrandMark } from '../ModelLogo.tsx'
import { LabelInfo, SettingsGroup, SettingsRow, isFieldOverridden } from '../settings-components.tsx'
import {
  ADVISOR_DEFAULT_ENABLED_FIELD, AUTO_COMPACTION_FIELD,
  DEFAULT_ADVISOR_DEFAULT_ENABLED, DEFAULT_AUTO_COMPACTION, DEFAULT_HIDE_PLUGIN_README,
  DEFAULT_REASONING_SEED, HIDE_PLUGIN_README_FIELD, REASONING_SEED_FIELD,
  type ConfigFormLike, type ConfigFormSnapshotLike,
} from '../plugin-settings.ts'

type Translate = (key: SeedLocaleKey, params?: Record<string, string>) => string
type FilterView = 'summary' | 'page'
type SettingsSnapshot = ConfigFormSnapshotLike<Record<string, unknown>> | undefined
type SectionKey = 'features' | 'notifications' | 'archived' | 'memory'

export interface SeedModelFilterProps {
  readonly view: FilterView
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>> | undefined
  readonly archivedT?: (key: ArchivedSessionsLocaleKey, params?: Record<string, string>) => string
  readonly memoryT?: (key: MemoryLocaleKey, params?: Record<string, string>) => string
  readonly memoryPickDirectory?: () => Promise<string | null>
}

interface ApiEnvelope<T> {
  readonly ok?: boolean
  readonly value?: T
  readonly error?: string | { readonly message?: string }
}

interface SaveValue { readonly disabledModelIds: readonly string[] }

const pageStyle: CSSProperties = { color: 'var(--dsw-alias-label-primary)', display: 'flex', flexDirection: 'column', gap: 24, maxWidth: 780, minWidth: 0, padding: '4px 0 16px', width: '100%' }
const panelStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 24, minWidth: 0 }
const noticeStyle: CSSProperties = { background: 'var(--dsw-alias-bg-module-platform)', borderRadius: 'var(--dsw-radius-md)', color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', margin: 0, padding: '8px 12px' }
const divider = '0.5px solid var(--dsw-alias-border-l2)'
const plainRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '10px 16px', justifyContent: 'space-between', minHeight: 58, padding: '14px 0' }
const copyStyle: CSSProperties = { display: 'flex', flex: '1 1 200px', flexDirection: 'column', gap: 4, minWidth: 0 }
const titleRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, minWidth: 0 }
const titleStyle: CSSProperties = { color: 'var(--dsw-alias-label-primary)', fontSize: 14, lineHeight: '22px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px' }
const actionsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }
// 复制自 dsh-multi-provider 的 model-checklist-styles.ts；只替换类名前缀，数值与选择器保持原样
const seedModelChecklistCss = `
.dsh-seed-mcl{box-sizing:border-box;color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;min-width:0;width:100%}
.dsh-seed-mcl-surface{background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl);box-sizing:border-box;display:flex;flex-direction:column;max-height:clamp(180px,44dvh,420px);min-width:0;overflow:hidden;padding:6px}
.dsh-seed-mcl-head{align-items:center;display:flex;flex:none;flex-wrap:wrap;gap:4px 8px;min-height:36px;padding:0 4px 4px;border-bottom:.5px solid var(--dsw-alias-border-l2)}
.dsh-seed-mcl-count{color:var(--dsw-alias-label-tertiary);flex:none;font-size:11px;font-variant-numeric:tabular-nums;line-height:16px;white-space:nowrap}
.dsh-seed-mcl-searchbox{align-items:center;display:flex;flex:1 1 100px;gap:6px;height:32px;min-width:0;padding:0 8px;border-radius:var(--dsw-radius-sm)}
.dsh-seed-mcl-searchbox:focus-within{box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
.dsh-seed-mcl-search-icon{color:var(--dsw-alias-label-tertiary);display:inline-flex;flex:none}
.dsh-seed-mcl-search{appearance:none;background:none;border:0;color:var(--dsw-alias-label-primary);flex:1;font:inherit;font-size:13px;line-height:20px;min-width:0;outline:none;padding:0;width:100%}
.dsh-seed-mcl-search::placeholder{color:var(--dsw-alias-label-caption)}
.dsh-seed-mcl-search::-webkit-search-cancel-button{-webkit-appearance:none;appearance:none}
.dsh-seed-mcl-search-clear{align-items:center;background:transparent;border:0;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);cursor:pointer;display:inline-flex;flex:none;height:24px;justify-content:center;padding:0;width:24px}
.dsh-seed-mcl-search-clear:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-seed-mcl-search-clear:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
.dsh-seed-mcl-head-actions{display:inline-flex;flex-wrap:wrap;gap:2px;margin-left:auto}
.dsh-seed-mcl-action{background:transparent;border:none;border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;line-height:18px;padding:3px 7px}
.dsh-seed-mcl-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dsh-seed-mcl-action:disabled{cursor:default;opacity:.45}
.dsh-seed-mcl-action:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dsh-seed-mcl-groups{display:flex;flex-direction:column;min-height:0;overflow-x:hidden;overflow-y:auto}
.dsh-seed-mcl-group{display:flex;flex-direction:column;gap:1px;min-width:0;position:relative}
.dsh-seed-mcl-group+.dsh-seed-mcl-group{margin-top:3px}
.dsh-seed-mcl-group-head{align-items:center;display:flex;flex-wrap:wrap;gap:4px 6px;min-height:22px;padding:4px 7px 2px}
.dsh-seed-mcl-group-label{align-items:center;color:var(--dsw-alias-label-tertiary);display:inline-flex;font-size:11px;font-weight:500;gap:5px;line-height:16px}
.dsh-seed-mcl-vendor-mono{align-items:center;background:var(--dsw-alias-interactive-bg-hover);border-radius:4px;color:var(--dsw-alias-label-secondary);display:inline-flex;flex:none;font-size:9px;font-weight:650;height:14px;justify-content:center;line-height:1;width:14px}
.dsh-seed-mcl-group-count{color:var(--dsw-alias-label-caption);font-size:11px;font-variant-numeric:tabular-nums;line-height:16px}
.dsh-seed-mcl-group-count[data-has-enabled=true]{color:var(--dsw-alias-state-business-primary);font-weight:600}
.dsh-seed-mcl-group-actions{display:inline-flex;gap:2px;margin-left:auto;opacity:0;transition:opacity .12s ease}
.dsh-seed-mcl-group:hover .dsh-seed-mcl-group-actions,.dsh-seed-mcl-group:focus-within .dsh-seed-mcl-group-actions{opacity:1}
@media(hover:none){.dsh-seed-mcl-group-actions{opacity:1}}
.dsh-seed-mcl-list{display:flex;flex-direction:column;gap:1px;min-width:0}
.dsh-seed-mcl-option{align-items:center;background:transparent;border:none;border-radius:var(--dsw-radius-md,12px);box-sizing:border-box;color:inherit;cursor:pointer;display:flex;font:inherit;gap:6px;min-height:34px;padding:5px 7px;text-align:left;width:100%}
@media(hover:hover){.dsh-seed-mcl-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-seed-mcl-option:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.dsh-seed-mcl-option:disabled{cursor:default;opacity:.55}
.dsh-seed-mcl-option>svg{flex:none}
.dsh-seed-mcl-with-details{position:relative;min-width:0}
.dsh-seed-mcl-with-details .dsh-seed-mcl-check{margin-inline-start:22px}
.dsh-seed-mcl-with-details>.dsha-setting-hint{position:absolute;inset-inline-end:28px;top:calc(50% - 10px)}
.dsh-seed-mcl-copy{display:flex;flex:1;flex-direction:column;gap:1px;min-width:0}
.dsh-seed-mcl-name{color:inherit;font-size:13px;font-weight:400;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-seed-mcl-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:14px}
.dsh-seed-mcl-meta{color:var(--dsw-alias-label-tertiary);flex:none;font-size:11px;font-variant-numeric:tabular-nums;line-height:14px;white-space:nowrap}
.dsh-seed-mcl-check{align-items:center;color:var(--dsw-alias-label-primary);display:inline-flex;flex:0 0 14px;height:14px;justify-content:center;width:14px}
.dsh-seed-mcl-check svg{display:block;height:14px;width:14px}
.dsh-seed-mcl-option[aria-checked=true] .dsh-seed-mcl-check{display:inline-flex}
.dsh-seed-mcl-footer{align-items:center;border-top:.5px solid var(--dsw-alias-border-l2);display:flex;flex:none;justify-content:flex-end;padding:6px 4px 0}
.dsh-seed-mcl-empty{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0;padding:18px 10px;text-align:center}
:is(.dsh-seed-mcl,.dsha-context-identity) .dsh-mbrand-mono:not(.dsh-mbrand-color){display:none}
body[data-ds-dark-theme] :is(.dsh-seed-mcl,.dsha-context-identity) .dsh-mbrand-color:not(.dsh-mbrand-mono){display:none}
body[data-ds-dark-theme] :is(.dsh-seed-mcl,.dsha-context-identity) .dsh-mbrand-mono:not(.dsh-mbrand-color){display:block}
@media(max-width:560px){.dsh-seed-mcl{width:100%}}
.dsh-seed-scope-dialog[role="dialog"]{max-width:none;width:min(1072px,calc(100vw - 48px))}
`
const CHECK_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25"><path vector-effect="non-scaling-stroke" d="M2.75 8.5L5.9 11.65C6.28 12.03 6.9 12.02 7.27 11.63L13.25 5.25"/></svg>'
const SEARCH_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4L14 14" stroke-linecap="round"/></svg>'
const CLEAR_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M4 4l8 8M12 4l-8 8" stroke-linecap="round"/></svg>'
const modelIdStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }

function messageOf(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

async function requestFilter(init?: RequestInit): Promise<ReasoningSeedModelFilterDto | SaveValue> {
  const response = await fetch(REASONING_SEED_MODELS_PATH, { ...init, credentials: 'same-origin' })
  const envelope = await response.json().catch(() => null) as ApiEnvelope<ReasoningSeedModelFilterDto | SaveValue> | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) {
    throw new Error(messageOf(envelope?.error ?? `HTTP ${response.status}`))
  }
  return envelope.value
}

async function loadFilter(signal: AbortSignal): Promise<ReasoningSeedModelFilterDto> {
  return await requestFilter({ signal }) as ReasoningSeedModelFilterDto
}

async function saveFilter(disabledModelIds: readonly string[]): Promise<readonly string[]> {
  const value = await requestFilter({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ disabledModelIds }),
  }) as SaveValue
  setSeedDisabledModels(value.disabledModelIds)
  return value.disabledModelIds
}

function sameSelection(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of left) if (!right.has(id)) return false
  return true
}

export function seedModelGroups(groups: readonly ReasoningSeedProviderGroupDto[]): ReasoningSeedProviderGroupDto[] {
  return groups.map(group => ({ ...group, models: group.models.filter(model => !isExcludedSeedModel(model.id)) }))
    .filter(group => group.models.length > 0)
}

export function matchingGroups(groups: readonly ReasoningSeedProviderGroupDto[], query: string): readonly ReasoningSeedProviderGroupDto[] {
  return matchingModelGroups(groups, query)
}

/** 思考强度行：独立导出供单元测试覆盖档位选择、不可用与重试 */
export function ModelEffortRow({ t, feature, selected, levels, disabled, saving, failed, save, retry }: {
  t: Translate
  feature: 'optimizer' | 'research' | 'maintenance'
  selected: OptimizerModel
  levels: OptimizerEfforts | null | undefined
  disabled: boolean
  saving: boolean
  failed: boolean
  save: (route: OptimizerModel) => void
  retry: () => void
}): React.JSX.Element {
  const stale = levels !== undefined && levels !== null && selected.reasoningEffort !== undefined && !levels.efforts.some(e => e.id === selected.reasoningEffort)
  return <SettingsRow label={t(`${feature}EffortLabel`)} info={t(`${feature}EffortHint`)} last
    meta={stale ? t('optimizerEffortStale') : undefined}
    status={levels === null || failed ? <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      {levels === null && <span style={errorStyle} role="alert">{t('optimizerEffortLoadFailed')}</span>}
      {failed && <span style={errorStyle} role="alert">{t('optimizerEffortSaveFailed')}</span>}
    </div> : undefined}>
    {levels === null
      ? <Button variant="outline" size="sm" disabled={disabled || saving} onClick={retry}>{t('filterRetry')}</Button>
      : <EffortRouteMenu t={t} label={t(`${feature}EffortLabel`)} selected={selected} levels={levels} disabled={disabled} saving={saving} onSave={save} />}
  </SettingsRow>
}

function ModelRouteRows({ modelField, configForm, snapshot, t, groups, loading, loadFailed }: Pick<SeedModelFilterProps, 'configForm' | 't'> & {
  modelField: typeof OPTIMIZER_FIELD | typeof MEMORY_RESEARCH_MODEL_FIELD | typeof MEMORY_MAINTENANCE_MODEL_FIELD
  snapshot: SettingsSnapshot
  groups: readonly ReasoningSeedProviderGroupDto[]
  loading: boolean
  loadFailed: boolean
}): React.JSX.Element {
  const [saving, setSaving] = useState<'model' | 'effort'>()
  const [failed, setFailed] = useState<'model' | 'effort'>()
  const [retry, setRetry] = useState(0)
  const feature = modelField === OPTIMIZER_FIELD ? 'optimizer' : modelField === MEMORY_RESEARCH_MODEL_FIELD ? 'research' : 'maintenance'
  const configured = snapshot?.value?.[modelField]
  const selected = optimizerModelOf(configured)
  const provider = groups.find(group => group.id === selected?.provider)
  const model = provider?.models.find(row => row.id === selected?.model)
  const label = selected ? `${provider?.name ?? selected.provider} / ${model?.name ?? selected.model}` : t(`${feature}Choose`)
  const locked = snapshot?.status !== 'ready' || !snapshot.writable
  const disabled = loading || loadFailed || locked
  const hasEffortRow = Boolean(selected && model && !loading && !loadFailed)
  const levels = useModelEfforts(OPTIMIZER_PATH, selected, hasEffortRow, retry)

  let meta: string | undefined
  if (!loading && !loadFailed && !model) {
    if (selected) meta = t(`${feature}Unavailable`)
    else if (!groups.length) meta = t('filterNoModels')
  }

  const save = async (field: 'model' | 'effort', route: OptimizerModel | null | undefined) => {
    if (!configForm || locked || saving !== undefined || route === undefined || (route !== null && disabled)) return
    if (field === 'model' && route && route.provider === selected?.provider && route.model === selected.model) return
    setFailed(undefined)
    setSaving(field)
    try {
      const accepted = route === null ? await configForm.unset(modelField) : await configForm.set(modelField, route)
      if (!accepted) setFailed(field)
    } catch {
      setFailed(field)
    } finally {
      setSaving(undefined)
    }
  }

  let selectorLabel = label
  if (loading) selectorLabel = t('seedLoading')
  if (saving === 'model') selectorLabel = t('filterSaving')
  return <>
    <SettingsRow label={t(`${feature}Label`)} info={t(`${feature}Hint`)}
      overridden={isFieldOverridden(snapshot?.user, [modelField])} overriddenLabel={t('configOverridden')}
      resetLabel={t('configReset')} resetAriaLabel={t('configResetLabel', { label: t(`${feature}Label`) })} onReset={() => { void save('model', null) }} resetDisabled={saving !== undefined}
      disabled={locked} last={!hasEffortRow}
      meta={meta}
      status={failed === 'model' ? <span style={errorStyle} role="alert">{t(`${feature}SaveFailed`)}</span> : undefined}>
      <ModelRouteMenu t={t} label={selectorLabel}
        groups={groups} selected={selected} disabled={disabled || groups.length === 0} saving={saving !== undefined}
        onSelect={(route) => { void save('model', route) }} />
    </SettingsRow>
    {hasEffortRow && selected && model &&
      <ModelEffortRow feature={feature} key={selected.provider + '/' + selected.model} t={t} selected={selected}
        levels={levels} disabled={disabled} saving={saving === 'effort'} failed={failed === 'effort'}
        save={(route) => { void save('effort', route) }} retry={() => setRetry(n => n + 1)} />}
  </>
}

function ConfigControlRow({ configForm, snapshot, field, fallback, label, hint, info, meta, last, t }: Pick<SeedModelFilterProps, 'configForm' | 't'> & {
  readonly snapshot: SettingsSnapshot
  readonly field: string
  readonly fallback: boolean | 'always' | 'ask'
  readonly label: string
  readonly hint: string
  readonly info?: string
  readonly meta?: string
  readonly last?: boolean
}): React.JSX.Element {
  const id = useId()
  const [pending, setPending] = useState<boolean | 'off' | 'unfocused' | 'always' | 'ask' | 'auto' | 'disabled' | null>()
  const [failed, setFailed] = useState(false)
  const value = pending ?? snapshot?.value?.[field]
  const disabled = pending !== undefined || snapshot?.status !== 'ready' || !snapshot.writable
  const save = async (next: boolean | 'off' | 'unfocused' | 'always' | 'ask' | 'auto' | 'disabled' | null) => {
    if (!configForm || disabled) return
    setPending(next)
    setFailed(false)
    try {
      const accepted = next === null ? await configForm.unset(field) : await configForm.set(field, next)
      if (!accepted) setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setPending(undefined)
    }
  }
  return <SettingsRow label={label} hint={hint} info={info} meta={meta} last={last}
    overridden={isFieldOverridden(snapshot?.user, [field])} overriddenLabel={t('configOverridden')}
    resetLabel={t('configReset')} resetAriaLabel={t('configResetLabel', { label })} onReset={() => { void save(null) }} resetDisabled={disabled} disabled={disabled}
    status={failed ? <span style={errorStyle} role="alert">{t('configSaveFailed')}</span> : undefined}>
    {fallback === 'ask' && <SegmentedControl id={id} disabled={disabled} label={label}
      value={value === 'auto' || value === 'disabled' ? value : fallback}
      options={(['ask', 'auto', 'disabled'] as const).map(mode => ({ value: mode, label: t(`registration_${mode}`) }))}
      onChange={next => { void save(next) }} />}
    {fallback === 'always'
      ? <SegmentedControl id={id} disabled={disabled} label={label}
          value={value === 'off' || value === 'unfocused' ? value : fallback}
          options={(['off', 'unfocused', 'always'] as const).map(mode => ({ value: mode, label: t(`window_${mode}`) }))}
          onChange={next => { void save(next) }} />
      : typeof fallback === 'boolean' && <Switch checked={typeof value === 'boolean' ? value : fallback} disabled={disabled} label={label} onChange={next => { void save(next) }} />}
  </SettingsRow>
}
/** 精简思考生效范围：卡片内一行摘要，点开原生 Modal 集中搜索、按供应商批量勾选并保存 */
function SeedScopeCard({ t, groups, snapshot, loading, loadError, failures, reload, last = true }: {
  readonly t: Translate
  readonly groups: readonly ReasoningSeedProviderGroupDto[]
  readonly snapshot: ReasoningSeedModelFilterDto | null
  readonly loading: boolean
  readonly loadError: string | null
  readonly failures: readonly { id: string; name: string; message: string }[]
  readonly reload: () => void
  readonly last?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set())
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState(false)

  useEffect(() => {
    if (!snapshot) return
    const next = new Set(snapshot.disabledModelIds.filter(id => !isExcludedSeedModel(id)))
    setDraft(next)
    setSaved(next)
  }, [snapshot])

  const allIds = useMemo(() => {
    const ids = new Set<string>()
    for (const group of groups) for (const model of group.models) ids.add(model.id)
    return ids
  }, [groups])

  const countEnabled = (set: ReadonlySet<string>): number => {
    let count = 0
    for (const id of allIds) if (!set.has(id)) count += 1
    return count
  }

  const visibleGroups = useMemo(() => matchingGroups(groups, query), [groups, query])
  const visibleIds = useMemo(() => {
    const ids = new Set<string>()
    for (const group of visibleGroups) for (const model of group.models) ids.add(model.id)
    return ids
  }, [visibleGroups])
  const dirty = useMemo(() => !sameSelection(draft, saved), [draft, saved])

  const editDraft = (change: (next: Set<string>) => void): void => {
    setDraft(current => { const next = new Set(current); change(next); return next })
    setSaveError(null)
    setSavedNotice(false)
  }
  const toggleModel = (id: string, enabled: boolean): void => {
    editDraft(next => { if (enabled) next.delete(id); else next.add(id) })
  }
  const toggleSet = (ids: Iterable<string>, enabled: boolean): void => {
    editDraft(next => { for (const id of ids) { if (enabled) next.delete(id); else next.add(id) } })
  }

  const save = async (): Promise<void> => {
    if (saving || !dirty) return
    setSaving(true)
    setSaveError(null)
    setSavedNotice(false)
    try {
      const ids = await saveFilter([...draft])
      const next = new Set(ids.filter(id => !isExcludedSeedModel(id)))
      setDraft(next)
      setSaved(next)
      setSavedNotice(true)
    } catch (error) {
      setSaveError(messageOf(error))
    } finally {
      setSaving(false)
    }
  }

  const rowStyle: CSSProperties = { ...plainRowStyle, borderBottom: last ? undefined : divider }
  const summary = loading
    ? t('filterLoading')
    : loadError !== null ? t('filterLoadFailed')
    : allIds.size === 0 ? (snapshot?.groups.length ? t('filterAllExcluded') : t('filterNoModels'))
    : undefined

  return <>
    <div style={rowStyle}>
      <div style={copyStyle}>
        <div style={titleRowStyle}>
          <span style={titleStyle}>{t('filterScopeLabel')}</span>
          {dirty && <Tag tone="warning">{t('filterUnsaved')}</Tag>}
          {!dirty && savedNotice && <Tag tone="success">{t('filterSaved')}</Tag>}
        </div>
        {summary !== undefined && <span style={metaStyle} role={loading ? 'status' : undefined}>{summary}</span>}
        {loadError !== null && <span style={errorStyle} role="alert">{loadError}</span>}
        {failures.length > 0 && <span style={metaStyle}>{failures.map(f => t('filterFailure', { provider: f.name, message: f.message })).join('；')}</span>}
      </div>
      <div style={actionsStyle}>
        {!loading && loadError === null && allIds.size > 0 && <Tag tone="neutral">{t('filterSummary', { enabled: String(countEnabled(saved)), total: String(allIds.size) })}</Tag>}
        {loadError !== null
          ? <Button variant="outline" size="sm" onClick={reload}>{t('filterRetry')}</Button>
          : <Button variant="outline" size="sm" disabled={loading || groups.length === 0} aria-haspopup="dialog" onClick={() => { setDraft(new Set(saved)); setSaveError(null); setSavedNotice(false); setOpen(true) }}>{t('filterExpand')}</Button>}
      </div>
    </div>
    <Modal
      open={open}
      onClose={() => { if (!saving) setOpen(false) }}
      title={t('filterTitle')}
      closeLabel={t('filterClose')}
      className="dsh-seed-scope-dialog"
      footer={
        <>
          <Button variant="outline" size="md" disabled={saving} onClick={() => setOpen(false)}>{t('filterCancel')}</Button>
          <Button variant="outline" size="md" disabled={saving || !dirty} onClick={() => { setDraft(new Set(saved)); setSaveError(null); setSavedNotice(false) }}>{t('filterReset')}</Button>
          <Button variant="primary" size="md" disabled={saving || !dirty} onClick={() => { void save() }}>{saving ? t('filterSaving') : t('filterSave')}</Button>
        </>
      }>
      <style>{seedModelChecklistCss}</style>
      <div className="dsh-seed-mcl">
        <div className="dsh-seed-mcl-surface">
          <div className="dsh-seed-mcl-head">
            <span className="dsh-seed-mcl-count">{countEnabled(draft)}/{allIds.size}</span>
            <LabelInfo text={t('filterIntro')} label={t('filterIntroLabel')} />
            <div className="dsh-seed-mcl-searchbox">
              <span className="dsh-seed-mcl-search-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: SEARCH_SVG }} />
              <input type="search" className="dsh-seed-mcl-search" value={query} placeholder={t('filterSearch')} aria-label={t('filterSearch')} onChange={event => setQuery(event.target.value)} />
              {query !== '' ? <button type="button" className="dsh-seed-mcl-search-clear" aria-label={t('filterClearSearch')} onClick={() => setQuery('')} dangerouslySetInnerHTML={{ __html: CLEAR_SVG }} /> : null}
            </div>
            <span className="dsh-seed-mcl-head-actions">
              <button type="button" className="dsh-seed-mcl-action" disabled={saving || visibleIds.size === 0 || visibleCount(visibleIds, draft) === visibleIds.size} onClick={() => toggleSet(visibleIds, true)}>{t(query.trim() ? 'filterMatchAll' : 'filterAll')}</button>
              <button type="button" className="dsh-seed-mcl-action" disabled={saving || visibleIds.size === 0 || visibleCount(visibleIds, draft) === 0} onClick={() => toggleSet(visibleIds, false)}>{t(query.trim() ? 'filterMatchNone' : 'filterNone')}</button>
            </span>
          </div>
          <div className="dsh-seed-mcl-groups">
            <div className="dsh-seed-mcl-list" role="group" aria-label={t('filterTitle')}>
              {visibleGroups.map(group => {
                const ids = group.models.map(model => model.id)
                const checked = ids.reduce((count, id) => count + (draft.has(id) ? 0 : 1), 0)
                const groupMark = groupBrandMark(group)
                return <section key={group.id} className="dsh-seed-mcl-group" aria-label={group.name}>
                  <div className="dsh-seed-mcl-group-head">
                    <span className="dsh-seed-mcl-group-label" title={group.id}>
                      {groupMark !== null
                        ? <ModelLogo mark={groupMark} size={14} />
                        : <span className="dsh-seed-mcl-vendor-mono" aria-hidden="true">{group.name.trim().charAt(0).toUpperCase() || '?'}</span>}
                      {group.name}
                      <span className="dsh-seed-mcl-group-count" data-has-enabled={checked > 0}>{t('filterGroupCount', { enabled: String(checked), total: String(ids.length) })}</span>
                    </span>
                    <span className="dsh-seed-mcl-group-actions">
                      <button type="button" className="dsh-seed-mcl-action" disabled={saving || checked === ids.length} onClick={() => toggleSet(ids, true)}>{t('filterSelectGroup')}</button>
                      <button type="button" className="dsh-seed-mcl-action" disabled={saving || checked === 0} onClick={() => toggleSet(ids, false)}>{t('filterClearGroup')}</button>
                    </span>
                  </div>
                  {group.models.map(model => {
                    const enabled = !draft.has(model.id)
                    const mark = modelBrandMark(model.id, model.name)
                    return <button key={model.id} type="button" role="checkbox" aria-checked={enabled} className="dsh-seed-mcl-option" data-enabled={enabled} disabled={saving} title={model.id} onClick={() => toggleModel(model.id, !enabled)}>
                      <ModelLogo mark={mark} size={18} />
                      <span className="dsh-seed-mcl-copy">
                        <span className="dsh-seed-mcl-name">{model.name}</span>
                      </span>
                      <span className="dsh-seed-mcl-check" aria-hidden="true" dangerouslySetInnerHTML={{ __html: enabled ? CHECK_SVG : '' }} />
                    </button>
                  })}
                </section>
              })}
            </div>
            {visibleGroups.length === 0 ? <p className="dsh-seed-mcl-empty" role="status">{t('filterNoMatch')}</p> : null}
          </div>
        </div>
      </div>
      <p style={{ ...(saveError !== null ? errorStyle : metaStyle), margin: 0, minHeight: 18 }} role={saveError !== null ? 'alert' : 'status'}>
        {saveError !== null ? t('filterSaveFailed', { message: saveError })
          : dirty ? t('filterUnsaved')
          : savedNotice ? t('filterSaved') : null}
      </p>
    </Modal>
  </>
}

function visibleCount(ids: ReadonlySet<string>, draft: ReadonlySet<string>): number {
  let count = 0
  for (const id of ids) if (!draft.has(id)) count += 1
  return count
}

/** Plugin-page entry: bundle configuration renders only its page view. */
export function SeedModelFilterSettings(props: SeedModelFilterProps): React.JSX.Element | null {
  if (props.view !== 'page') return null
  return <SettingsPage t={props.t} configForm={props.configForm} archivedT={props.archivedT} memoryT={props.memoryT} memoryPickDirectory={props.memoryPickDirectory} />
}

function SettingsPage({ t, configForm, archivedT, memoryT, memoryPickDirectory }: {
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>> | undefined
  readonly archivedT?: (key: ArchivedSessionsLocaleKey, params?: Record<string, string>) => string
  readonly memoryT?: (key: MemoryLocaleKey, params?: Record<string, string>) => string
  readonly memoryPickDirectory?: () => Promise<string | null>
}): React.JSX.Element {
  const subscribe = useCallback((notify: () => void) => configForm?.subscribe(notify) ?? (() => {}), [configForm])
  const settings = useSyncExternalStore(subscribe, () => configForm?.getSnapshot(), () => configForm?.getSnapshot())
  const rowProps = { configForm, snapshot: settings, t }
  const [section, setSection] = useState<SectionKey>('features')
  const successSequence = useRef(0)
  const [success, setSuccess] = useState<{ id: number; text: string }>()
  const showSuccess = (text: string) => setSuccess({ id: ++successSequence.current, text })
  const [snapshot, setSnapshot] = useState<ReasoningSeedModelFilterDto | null>(null)
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const groups = useMemo(() => seedModelGroups(snapshot?.groups ?? []), [snapshot])
  const tabsId = useId()

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    void loadFilter(controller.signal).then((value) => {
      if (controller.signal.aborted) return
      setSnapshot(value)
      setSeedDisabledModels(value.disabledModelIds)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoadError(messageOf(error))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [reload])

  const tab = (value: SectionKey, label: string) => ({
    value, label, id: `${tabsId}-${value}`, panelId: `${tabsId}-${value}-panel`
  })
  const tabs: readonly [{ value: SectionKey; label: string; id: string; panelId: string }, ...{ value: SectionKey; label: string; id: string; panelId: string }[]] = [
    tab('features', t('sectionFeatures')),
    tab('notifications', t('sectionNotifications')),
    tab('archived', t('sectionArchived')),
    tab('memory', t('sectionMemory')),
  ]

  const panelProps = (key: SectionKey) => ({
    id: `${tabsId}-${key}-panel`,
    role: 'tabpanel' as const,
    'aria-labelledby': `${tabsId}-${key}`,
    style: section === key ? panelStyle : { ...panelStyle, display: 'none' },
    'aria-hidden': section !== key,
  })

  return <div style={pageStyle}>
    <div style={{ maxWidth: 480 }}>
      <SegmentedTabs items={tabs} value={section} onChange={setSection} label={t('sectionNavLabel')} size="sm" />
    </div>
    {(!settings || settings.status === 'unavailable') && <p style={noticeStyle} role="status">{t('configUnavailable')}</p>}
    {settings?.status === 'ready' && !settings.writable && <p style={noticeStyle} role="status">{t('configReadOnly')}</p>}

    <section {...panelProps('features')}>
      <SettingsGroup title={t('groupOptimize')}>
        <ModelRouteRows modelField={OPTIMIZER_FIELD} {...rowProps} groups={snapshot?.groups ?? []} loading={loading} loadFailed={loadError !== null} />
      </SettingsGroup>

      <SettingsGroup title={t('groupSeed')}>
        <ConfigControlRow {...rowProps} field={REASONING_SEED_FIELD} fallback={DEFAULT_REASONING_SEED}
          label={t('seedDefaultLabel')} hint={t('seedDefaultHint')} last={false} />
        <SeedScopeCard t={t} groups={groups} snapshot={snapshot} loading={loading} loadError={loadError}
          failures={snapshot?.failures ?? []} reload={() => setReload(n => n + 1)} />
      </SettingsGroup>

      <SettingsGroup title={t('groupAdvisor')}>
        <AdvisorModelSettings {...rowProps} groups={snapshot?.groups ?? []} loading={loading} loadFailed={loadError !== null} />
        <ConfigControlRow {...rowProps} field={ADVISOR_DEFAULT_ENABLED_FIELD} fallback={DEFAULT_ADVISOR_DEFAULT_ENABLED}
          label={t('advisorDefaultLabel')} hint={t('advisorDefaultHint')} last />
      </SettingsGroup>

      <SettingsGroup title={t('groupContext')}>
        <ConfigControlRow {...rowProps} field={AUTO_COMPACTION_FIELD} fallback={DEFAULT_AUTO_COMPACTION}
          label={t('autoCompactionLabel')} hint={t('autoCompactionHint')} last />
      </SettingsGroup>

      <SettingsGroup title={t('groupPage')}>
        <ConfigControlRow {...rowProps} field={HIDE_PLUGIN_README_FIELD} fallback={DEFAULT_HIDE_PLUGIN_README}
          label={t('readmeHideLabel')} hint={t('readmeHideHint')} last />
      </SettingsGroup>
    </section>

    <section {...panelProps('notifications')}>
      <SettingsGroup title={t('notifyBellGroup')} hint={t('notifyBellHint')}>
        <ConfigControlRow {...rowProps} field="turnNotifications" fallback={true}
          label={t('turnNotificationsLabel')} hint={t('turnNotificationsHint')} />
        <ConfigControlRow {...rowProps} field="interactionNotifications" fallback={true}
          label={t('interactionNotificationsLabel')} hint={t('interactionNotificationsHint')} last />
      </SettingsGroup>
      <SettingsGroup title={t('notifyWindowGroup')}>
        <ConfigControlRow {...rowProps} field="windowNotifications" fallback="always"
          label={t('windowNotificationsLabel')} hint={t('windowNotificationsHint')} last />
      </SettingsGroup>
    </section>

    <section {...panelProps('archived')}>
      {archivedT !== undefined && <ArchivedSessionsTab t={archivedT} onSuccess={showSuccess} />}
    </section>

    <section {...panelProps('memory')}>
      <SettingsGroup title={t('runtimeContextGroup')}>
        <ConfigControlRow {...rowProps} field="memoryRuntimeContextEnabled" fallback={true}
          label={t('runtimeContextLabel')} hint={t('runtimeContextHint')} last />
      </SettingsGroup>
      <SettingsGroup title={t('groupMemoryProjects')}>
        <ConfigControlRow {...rowProps} field="memoryProjectRegistrationPolicy" fallback="ask"
          label={t('registrationLabel')} hint={t('registrationHint')} last />
      </SettingsGroup>
      <SettingsGroup title={t('groupResearch')} aside={loadError !== null && <>
        <span style={errorStyle} role="alert">{t('filterLoadFailed')}</span>
        <Button variant="outline" size="sm" onClick={() => setReload(n => n + 1)}>{t('filterRetry')}</Button>
      </>}>
        <ConfigControlRow {...rowProps} field="memoryResearchEnabled" fallback={false}
          label={t('researchEnabledLabel')} hint={t('researchEnabledHint')} />
        <ConfigControlRow {...rowProps} field="memoryResearchOnStart" fallback={false}
          label={t('researchOnStartLabel')} hint={t('researchOnStartHint')} />
        <ModelRouteRows modelField={MEMORY_RESEARCH_MODEL_FIELD} {...rowProps} groups={snapshot?.groups ?? []} loading={loading} loadFailed={loadError !== null} />
      </SettingsGroup>
      <SettingsGroup title={t('groupMaintenance')}>
        <ConfigControlRow {...rowProps} field="memoryMaintenanceEnabled" fallback={false}
          label={t('maintenanceEnabledLabel')} hint={t('maintenanceEnabledHint')} />
        <ModelRouteRows modelField={MEMORY_MAINTENANCE_MODEL_FIELD} {...rowProps} groups={snapshot?.groups ?? []} loading={loading} loadFailed={loadError !== null} />
      </SettingsGroup>
      {memoryT !== undefined && <MemoryManager t={memoryT} onSuccess={showSuccess} pickDirectory={memoryPickDirectory} />}
    </section>
    {success && <Toast key={success.id} tone="success" text={success.text} onDone={() => setSuccess(undefined)} />}
  </div>
}
