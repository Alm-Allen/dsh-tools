import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Checkbox, IconChevronDownOutlineRegular, Input, Menu, SegmentedControl, Switch, Tag, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { OPTIMIZER_FIELD, OPTIMIZER_PATH, optimizerModelOf, type OptimizerEfforts, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import {
  isExcludedSeedModel,
  REASONING_SEED_MODELS_PATH,
  type ReasoningSeedModelFilterDto,
  type ReasoningSeedProviderGroupDto,
} from '../../shared/seed-contracts.ts'
import type { SeedLocaleKey } from './locales.ts'
import { selectableEfforts } from '../reasoning.ts'
import {
  ADVISOR_DEFAULT_ENABLED_FIELD,
  AUTO_COMPACTION_FIELD,
  DEFAULT_ADVISOR_DEFAULT_ENABLED,
  DEFAULT_AUTO_COMPACTION,
  DEFAULT_HIDE_PLUGIN_README,
  DEFAULT_REASONING_SEED,
  HIDE_PLUGIN_README_FIELD,
  REASONING_SEED_FIELD,
  type ConfigFormLike,
  type ConfigFormSnapshotLike,
} from '../plugin-settings.ts'

type Translate = (key: SeedLocaleKey, params?: Record<string, string>) => string
type FilterView = 'summary' | 'page'
type SettingsSnapshot = ConfigFormSnapshotLike<Record<string, unknown>> | undefined

export interface SeedModelFilterProps {
  readonly view: FilterView
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>> | undefined
}

interface ApiEnvelope<T> {
  readonly ok?: boolean
  readonly value?: T
  readonly error?: string | { readonly message?: string }
}

interface SaveValue { readonly disabledModelIds: readonly string[] }

const divider = '0.5px solid var(--dsw-alias-border-l2)'

const toolbarStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  minWidth: 0,
}

const toolbarActionsStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 4,
  justifyContent: 'flex-end',
}

const childStyle: React.CSSProperties = {
  borderInlineStart: divider,
  paddingInlineStart: 16,
  marginBottom: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  minWidth: 0,
}

const settingRowStyle: React.CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  gap: 12,
  justifyContent: 'space-between',
  padding: '12px 0',
}

const childRowStyle: React.CSSProperties = {
  ...settingRowStyle,
  padding: '2px 0',
  flexWrap: 'wrap',
  gap: 8,
}

const settingTextStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  flex: 1,
  minWidth: 0,
}

const settingLabelStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 13,
  fontWeight: 500,
  lineHeight: '20px',
}

const settingHintStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  lineHeight: '18px',
  margin: 0,
}

const groupsStyle: React.CSSProperties = {
  maxHeight: 'min(44vh, 400px)',
  overflowY: 'auto',
  overflowWrap: 'anywhere',
  paddingInline: 4,
}

const groupStyle: React.CSSProperties = {
  borderTop: divider,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
  padding: '8px 0 6px',
}

const groupHeadStyle: React.CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  fontWeight: 500,
  gap: 12,
  justifyContent: 'space-between',
  minWidth: 0,
}

const groupCountStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  flex: 'none',
  fontSize: 11,
  fontWeight: 400,
  lineHeight: '16px',
}

const modelsStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
  gap: '8px 16px',
  paddingInlineStart: 24,
  minWidth: 0,
}

const modelRowStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  gap: 2,
}

const modelIdStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
  lineHeight: '14px',
  overflow: 'hidden',
  paddingLeft: 24,
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const statusStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  lineHeight: '18px',
  margin: 0,
}

const failureStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  display: 'flex',
  flexDirection: 'column',
  fontSize: 12,
  gap: 2,
  lineHeight: '18px',
  margin: 0,
}

const footerStyle: React.CSSProperties = {
  alignItems: 'center',
  borderTop: divider,
  display: 'flex',
  flexWrap: 'wrap',
  gap: 8,
  paddingTop: 12,
}

const footerStatusStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  flex: '1 1 180px',
  fontSize: 12,
  lineHeight: '18px',
  minWidth: 0,
}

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
  const needle = query.trim().toLowerCase()
  if (needle === '') return groups
  const matched: ReasoningSeedProviderGroupDto[] = []
  for (const group of groups) {
    const providerMatch = `${group.name} ${group.id}`.toLowerCase().includes(needle)
    const models = providerMatch
      ? group.models
      : group.models.filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(needle))
    if (models.length > 0) matched.push({ ...group, models })
  }
  return matched
}

function SettingLabel({ label, t, user, field, disabled, reset }: {
  label: string
  t: Translate
  user: unknown
  field: string
  disabled: boolean
  reset: () => void
}): React.JSX.Element {
  const overridden = user !== null && typeof user === 'object' && Object.hasOwn(user, field)
  return <div style={{ ...toolbarStyle, gap: 6 }}>
    <span style={settingLabelStyle}>{label}</span>
    {overridden && <>
      <Tag tone="neutral">{t('configOverridden')}</Tag>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={reset}
        aria-label={t('configResetLabel', { label })}>{t('configReset')}</Button>
    </>}
  </div>
}

export function OptimizerEffortRow({ t, selected, levels, disabled, saving, failed, save, retry }: {
  t: Translate
  selected: OptimizerModel
  levels: OptimizerEfforts | null | undefined
  disabled: boolean
  saving: boolean
  failed: boolean
  save: (route: OptimizerModel) => void
  retry: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const { provider, model, reasoningEffort } = selected
  const current = levels?.provider === provider && levels.model === model ? levels : undefined
  const efforts = current ? selectableEfforts(provider, current) : []
  // 官方线路隐藏的 off 仍可能是已保存且可用的档位
  const selectedName = current?.efforts.find(effort => effort.id === reasoningEffort)?.name
  const defaultName = current?.efforts.find(effort => effort.id === current.defaultEffort)?.name
  const defaultLabel = defaultName ? t('optimizerEffortDefaultName', { name: defaultName }) : t('optimizerEffortDefault')
  const items = [{ id: '', label: defaultLabel }, ...efforts.map(({ id, name }) => ({ id, label: name }))]
  const selectedId = reasoningEffort ?? ''
  const unsupported = current !== undefined && !efforts.length && !reasoningEffort
  const locked = disabled || saving || !current || unsupported
  let label = selectedName ?? reasoningEffort ?? defaultLabel
  if (unsupported) label = t('optimizerEffortUnsupported')
  if (!current) label = t('seedLoading')
  if (saving) label = t('filterSaving')

  return <div style={{ ...childRowStyle, borderInlineStart: divider, paddingInlineStart: 16, marginBottom: 12 }}>
    <div style={{ ...settingTextStyle, flex: '1 1 280px' }}>
      <span style={settingLabelStyle}>{t('optimizerEffortLabel')}</span>
      <p style={settingHintStyle}>{t('optimizerEffortHint')}</p>
      {levels === null && <p style={settingHintStyle} role="alert">{t('optimizerEffortLoadFailed')}</p>}
      {current && reasoningEffort && !selectedName && <p style={settingHintStyle} role="status">{t('optimizerEffortStale')}</p>}
      {failed && <p style={settingHintStyle} role="alert">{t('optimizerEffortSaveFailed')}</p>}
    </div>
    {levels === null ? <Button variant="outline" size="sm" disabled={disabled} onClick={retry}>{t('filterRetry')}</Button>
      : <Menu open={open && !locked} portal align="end" autoFocus maxVisibleRows={9}
        anchor={<Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={open && !locked}
          aria-label={`${t('optimizerEffortLabel')}: ${label}`} title={label} disabled={locked} onClick={() => setOpen(!open)}>
          <span style={{ maxWidth: 'min(230px, 50vw)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
          <IconChevronDownOutlineRegular size={14} />
        </Button>}
        items={items} selectedId={selectedId} onClose={() => setOpen(false)} onSelect={id => {
          setOpen(false)
          if (locked || id === selectedId) return
          save(id === '' ? { provider, model } : { provider, model, reasoningEffort: id })
        }} />}
  </div>
}

function OptimizerModelRow({ configForm, snapshot, t, groups, loading, loadFailed }: Pick<SeedModelFilterProps, 'configForm' | 't'> & {
  snapshot: SettingsSnapshot
  groups: readonly ReasoningSeedProviderGroupDto[]
  loading: boolean
  loadFailed: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState<'model' | 'effort'>()
  const [failed, setFailed] = useState<'model' | 'effort'>()
  const [levels, setLevels] = useState<OptimizerEfforts | null>()
  const [retry, setRetry] = useState(0)
  const selected = optimizerModelOf(snapshot?.value?.[OPTIMIZER_FIELD])
  const provider = groups.find(group => group.id === selected?.provider)
  const model = provider?.models.find(row => row.id === selected?.model)
  const selectedId = selected && JSON.stringify([selected.provider, selected.model])
  const label = selected ? `${provider?.name ?? selected.provider} / ${model?.name ?? selected.model}` : t('optimizerChoose')
  const locked = saving !== undefined || snapshot?.status !== 'ready' || !snapshot.writable
  const disabled = loading || loadFailed || locked
  useEffect(() => {
    setLevels(undefined)
    if (!provider || !model || loading || loadFailed) return
    const controller = new AbortController()
    void fetch(OPTIMIZER_PATH, { credentials: 'same-origin', signal: controller.signal }).then(async response => {
      const { ok, value } = await response.json() as ApiEnvelope<OptimizerEfforts>
      if (controller.signal.aborted) return
      setLevels(response.ok && ok && value?.provider === provider.id && value.model === model.id ? value : null)
    }).catch(() => {
      if (!controller.signal.aborted) setLevels(null)
    })
    return () => controller.abort()
  }, [provider, model, loading, loadFailed, retry])

  const items: MenuEntry[] = []
  const routes = new Map<string, OptimizerModel>()
  if (open) {
    for (const group of matchingGroups(groups, query)) {
      items.push({ type: 'label', id: `provider:${group.id}`, text: group.name })
      for (const row of group.models) {
        const id = JSON.stringify([group.id, row.id])
        routes.set(id, { provider: group.id, model: row.id })
        items.push({ id, label: row.name === row.id ? row.name : `${row.name} · ${row.id}` })
      }
    }
  }
  const close = () => { setOpen(false); setQuery('') }
  const save = async (field: 'model' | 'effort', route: OptimizerModel | null | undefined) => {
    close()
    if (!configForm || locked || route === undefined || (route && disabled)) return
    if (field === 'model' && route && route.provider === selected?.provider && route.model === selected.model) return
    setFailed(undefined)
    setSaving(field)
    try {
      const accepted = route === null ? await configForm.unset(OPTIMIZER_FIELD) : await configForm.set(OPTIMIZER_FIELD, route)
      if (!accepted) setFailed(field)
    } catch {
      setFailed(field)
    } finally {
      setSaving(undefined)
    }
  }
  const modelRow = <div style={{ ...settingRowStyle, flexWrap: 'wrap', gap: 8 }}>
    <div style={{ ...settingTextStyle, flex: '1 1 280px' }}>
      <SettingLabel label={t('optimizerLabel')} t={t} user={snapshot?.user} field={OPTIMIZER_FIELD}
        disabled={locked} reset={() => { void save('model', null) }} />
      <p style={settingHintStyle}>{t('optimizerHint')}</p>
      {!loading && !loadFailed && !groups.length && <p style={settingHintStyle}>{t('filterNoModels')}</p>}
      {!loading && !loadFailed && selected && !model && <p style={settingHintStyle} role="status">{t('optimizerUnavailable')}</p>}
      {failed === 'model' && <p style={settingHintStyle} role="alert">{t('optimizerSaveFailed')}</p>}
    </div>
    <Menu open={open && !disabled} portal align="end" maxVisibleRows={9}
      anchor={<Button variant="outline" size="sm" aria-haspopup="menu" aria-expanded={open && !disabled}
        aria-label={`${t('optimizerLabel')}: ${label}`} title={label}
        disabled={disabled || !groups.length} onClick={() => open ? close() : setOpen(true)}>
        <span style={{ maxWidth: 'min(230px, 50vw)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {saving === 'model' ? t('filterSaving') : loading ? t('seedLoading') : label}
        </span>
        <IconChevronDownOutlineRegular size={14} />
      </Button>}
      items={items} selectedId={selectedId}
      search={{ value: query, onChange: setQuery, label: t('filterSearch'), emptyMessage: t('filterNoMatch') }}
      onSelect={id => { void save('model', routes.get(id)) }} onClose={close} />
  </div>
  return <>
    {modelRow}
    {!loading && !loadFailed && selected && model && <OptimizerEffortRow key={selectedId} t={t} selected={selected}
      levels={levels} disabled={disabled} saving={saving === 'effort'} failed={failed === 'effort'}
      save={route => { void save('effort', route) }} retry={() => setRetry(count => count + 1)} />}
  </>
}

function ConfigControlRow({
  configForm, snapshot, field, fallback, label, hint, t,
}: Pick<SeedModelFilterProps, 'configForm' | 't'> & {
  readonly snapshot: SettingsSnapshot
  readonly field: string
  readonly fallback: boolean | 'always'
  readonly label: string
  readonly hint: string
}): React.JSX.Element {
  const id = useId()
  const [pending, setPending] = useState<boolean | 'off' | 'unfocused' | 'always' | null>()
  const [failed, setFailed] = useState(false)
  const value = pending ?? snapshot?.value?.[field]
  const disabled = pending !== undefined || snapshot?.status !== 'ready' || !snapshot.writable
  const save = async (next: boolean | 'off' | 'unfocused' | 'always' | null) => {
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
  return <div style={{ ...settingRowStyle, borderTop: divider, flexWrap: 'wrap' }}>
    <div style={settingTextStyle}>
      <SettingLabel label={label} t={t} user={snapshot?.user} field={field} disabled={disabled} reset={() => { void save(null) }} />
      <p style={settingHintStyle}>{hint}</p>
      {failed && <p style={settingHintStyle} role="alert">{t('configSaveFailed')}</p>}
    </div>
    {fallback === 'always'
      ? <SegmentedControl id={id} disabled={disabled} label={label}
          value={value === 'off' || value === 'unfocused' ? value : fallback}
          options={(['off', 'unfocused', 'always'] as const).map(mode => ({ value: mode, label: t(`window_${mode}`) }))}
          onChange={next => { void save(next) }} />
      : <Switch checked={typeof value === 'boolean' ? value : fallback} disabled={disabled} label={label} onChange={next => { void save(next) }} />}
  </div>
}

/** Plugin-page entry: bundle configuration renders only its page view. */
export function SeedModelFilterSettings(props: SeedModelFilterProps): React.JSX.Element | null {
  if (props.view !== 'page') return null
  return <SeedModelFilterPage t={props.t} configForm={props.configForm} />
}

function SeedModelFilterPage({ t, configForm }: {
  readonly t: Translate
  readonly configForm?: ConfigFormLike<Record<string, unknown>> | undefined
}): React.JSX.Element {
  const subscribe = useCallback((notify: () => void) => configForm?.subscribe(notify) ?? (() => {}), [configForm])
  const settings = useSyncExternalStore(subscribe, () => configForm?.getSnapshot(), () => configForm?.getSnapshot())
  const rowProps = { configForm, snapshot: settings, t }
  const listId = useId()
  const [expanded, setExpanded] = useState(false)
  const [snapshot, setSnapshot] = useState<ReasoningSeedModelFilterDto | null>(null)
  const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set())
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set())
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedNotice, setSavedNotice] = useState(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    void loadFilter(controller.signal).then((value) => {
      if (controller.signal.aborted) return
      const disabled = new Set(value.disabledModelIds)
      setSnapshot(value)
      setDraft(disabled)
      setSaved(disabled)
      setSaveError(null)
      setSavedNotice(false)
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoadError(messageOf(error))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => { controller.abort() }
  }, [reload])

  const groups = useMemo(() => seedModelGroups(snapshot?.groups ?? []), [snapshot])
  const failures = snapshot?.failures ?? []
  const allIds = useMemo(() => {
    const ids = new Set<string>()
    for (const group of groups) for (const model of group.models) ids.add(model.id)
    return ids
  }, [groups])
  const enabledCount = useMemo(() => {
    let count = 0
    for (const id of allIds) if (!draft.has(id)) count += 1
    return count
  }, [allIds, draft])
  const visibleGroups = useMemo(() => matchingGroups(groups, query), [groups, query])
  const visibleIds = useMemo(() => {
    if (visibleGroups === groups) return allIds
    return new Set(visibleGroups.flatMap(group => group.models.map(model => model.id)))
  }, [visibleGroups, groups, allIds])
  const dirty = useMemo(() => !sameSelection(draft, saved), [draft, saved])

  const editDraft = useCallback((change: (next: Set<string>) => void): void => {
    setDraft((current) => {
      const next = new Set(current)
      change(next)
      return next
    })
    setSaveError(null)
    setSavedNotice(false)
  }, [])

  const toggleModel = useCallback((id: string, enabled: boolean): void => {
    editDraft((next) => { if (enabled) next.delete(id); else next.add(id) })
  }, [editDraft])

  const toggleGroup = useCallback((ids: Iterable<string>, enabled: boolean): void => {
    editDraft((next) => {
      for (const id of ids) { if (enabled) next.delete(id); else next.add(id) }
    })
  }, [editDraft])

  const revert = useCallback((): void => {
    setDraft(new Set(saved))
    setSaveError(null)
    setSavedNotice(false)
  }, [saved])

  const save = useCallback((): void => {
    if (saving || !dirty) return
    setSaving(true)
    setSaveError(null)
    setSavedNotice(false)
    void saveFilter([...draft]).then((ids) => {
      if (!mounted.current) return
      const next = new Set(ids)
      setDraft(next)
      setSaved(next)
      setSavedNotice(true)
    }, (error: unknown) => {
      if (mounted.current) setSaveError(messageOf(error))
    }).finally(() => {
      if (mounted.current) setSaving(false)
    })
  }, [dirty, draft, saving])

  return <div style={{ minWidth: 0 }}>
    {(!settings || settings.status === 'unavailable') && <p style={settingHintStyle} role="status">{t('configUnavailable')}</p>}
    {settings?.status === 'ready' && !settings.writable && <p style={settingHintStyle} role="status">{t('configReadOnly')}</p>}
    <OptimizerModelRow {...rowProps} groups={snapshot?.groups ?? []} loading={loading} loadFailed={loadError !== null} />
    <ConfigControlRow {...rowProps} field={REASONING_SEED_FIELD} fallback={DEFAULT_REASONING_SEED}
      label={t('seedDefaultLabel')} hint={t('seedDefaultHint')} />
    <section style={childStyle} aria-label={t('filterTitle')}>
      <div style={childRowStyle}>
        <div style={{ ...settingTextStyle, flex: '1 1 240px' }}>
          <div style={toolbarStyle}>
            <span style={settingLabelStyle}>{t('filterTitle')}</span>
            {!loading && loadError === null && allIds.size > 0 && <Tag tone="neutral">{t('filterSummary', { enabled: String(enabledCount), total: String(allIds.size) })}</Tag>}
            {!expanded && dirty && <Tag tone="warning">{t('filterUnsaved')}</Tag>}
          </div>
          <p style={settingHintStyle}>{t('filterNote')}</p>
        </div>
        {!loading && loadError === null && snapshot && allIds.size === 0 && <Button variant="outline" size="sm"
          onClick={() => setReload(value => value + 1)}>{t('filterRefresh')}</Button>}
        {!loading && loadError === null && allIds.size > 0 && <Button variant="outline" size="sm" aria-controls={listId}
          disabled={saving} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? 'filterCollapse' : 'filterExpand')}
          <span style={{ display: 'inline-flex', transform: expanded ? 'rotate(180deg)' : undefined }}><IconChevronDownOutlineRegular size={14} /></span>
        </Button>}
      </div>
      {loading && <p style={statusStyle} role="status">{t('filterLoading')}</p>}
      {!loading && loadError !== null && <div style={failureStyle} role="alert">
        <span>{t('filterLoadFailed')}</span>
        <span>{loadError}</span>
        <span><Button variant="outline" size="sm" onClick={() => { setReload((value) => value + 1) }}>{t('filterRetry')}</Button></span>
      </div>}
      {!loading && loadError === null && snapshot && allIds.size === 0 && <p style={statusStyle}>{t(snapshot.groups.length ? 'filterAllExcluded' : 'filterNoModels')}</p>}
      {!loading && loadError === null && failures.length > 0 && <div style={failureStyle} role="status">
        {failures.map((failure) => <span key={failure.id}>{t('filterFailure', { provider: failure.name, message: failure.message })}</span>)}
      </div>}
      {expanded && !loading && loadError === null && allIds.size > 0 && <div id={listId} style={{ display: 'grid', gap: 10, gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <p style={settingHintStyle}>{t('filterIntro')}</p>
        <div style={toolbarStyle}>
          <div style={{ display: 'grid', flex: '1 1 220px', minWidth: 0 }}>
            <Input type="search" value={query} placeholder={t('filterSearch')} aria-label={t('filterSearch')}
              onChange={(event) => { setQuery(event.target.value) }} />
          </div>
          <div style={toolbarActionsStyle}>
            <Button variant="ghost" size="sm" disabled={saving || dirty} onClick={() => { setReload((value) => value + 1) }}>{t('filterRefresh')}</Button>
            <Button variant="outline" size="sm" disabled={saving || !visibleIds.size} onClick={() => toggleGroup(visibleIds, true)}>{t(query.trim() ? 'filterMatchAll' : 'filterAll')}</Button>
            <Button variant="outline" size="sm" disabled={saving || !visibleIds.size} onClick={() => toggleGroup(visibleIds, false)}>{t(query.trim() ? 'filterMatchNone' : 'filterNone')}</Button>
          </div>
        </div>
        {visibleGroups.length === 0 && <p style={statusStyle}>{t('filterNoMatch')}</p>}
        {visibleGroups.length > 0 && <div style={groupsStyle}>
          {visibleGroups.map((group) => {
            const ids = group.models.map((model) => model.id)
            const checked = ids.reduce((count, id) => count + (draft.has(id) ? 0 : 1), 0)
            return <section key={group.id} style={groupStyle}>
              <div style={groupHeadStyle}>
                <Checkbox
                  checked={checked === ids.length}
                  indeterminate={checked > 0 && checked < ids.length}
                  disabled={saving}
                  label={group.name}
                  title={group.id}
                  onChange={(enabled) => { toggleGroup(ids, enabled) }}
                />
                <span style={groupCountStyle}>{t('filterGroupCount', { enabled: String(checked), total: String(ids.length) })}</span>
              </div>
              <div style={modelsStyle}>
                {group.models.map((model) => <div key={model.id} style={modelRowStyle}>
                  <Checkbox
                    checked={!draft.has(model.id)}
                    disabled={saving}
                    label={model.name}
                    title={model.id}
                    onChange={(enabled) => { toggleModel(model.id, enabled) }}
                  />
                  {model.name !== model.id && <span style={modelIdStyle} title={model.id}>{model.id}</span>}
                </div>)}
              </div>
            </section>
          })}
        </div>}
        <div style={footerStyle}>
          <span style={footerStatusStyle} role="status">
            {saveError !== null
              ? t('filterSaveFailed', { message: saveError })
              : dirty ? t('filterUnsaved') : savedNotice ? t('filterSaved') : ''}
          </span>
          <Button variant="outline" size="sm" disabled={saving || !dirty} onClick={revert}>{t('filterReset')}</Button>
          <Button variant="primary" size="sm" disabled={saving || !dirty} onClick={save}>
            {saving ? t('filterSaving') : t('filterSave')}
          </Button>
        </div>
      </div>}
    </section>
    <ConfigControlRow {...rowProps} field={ADVISOR_DEFAULT_ENABLED_FIELD} fallback={DEFAULT_ADVISOR_DEFAULT_ENABLED}
      label={t('advisorDefaultLabel')} hint={t('advisorDefaultHint')} />
    <ConfigControlRow {...rowProps} field={AUTO_COMPACTION_FIELD} fallback={DEFAULT_AUTO_COMPACTION}
      label={t('autoCompactionLabel')} hint={t('autoCompactionHint')} />
    <ConfigControlRow {...rowProps} field="turnNotifications" fallback={true}
      label={t('turnNotificationsLabel')} hint={t('turnNotificationsHint')} />
    <ConfigControlRow {...rowProps} field="interactionNotifications" fallback={true}
      label={t('interactionNotificationsLabel')} hint={t('interactionNotificationsHint')} />
    <ConfigControlRow {...rowProps} field="windowNotifications" fallback="always"
      label={t('windowNotificationsLabel')} hint={t('windowNotificationsHint')} />
    <ConfigControlRow {...rowProps} field={HIDE_PLUGIN_README_FIELD} fallback={DEFAULT_HIDE_PLUGIN_README}
      label={t('readmeHideLabel')} hint={t('readmeHideHint')} />
  </div>
}
