import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, Checkbox, IconChevronDownOutlineRegular, Input, Menu, Switch, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { OPTIMIZER_FIELD, OPTIMIZER_PATH, optimizerModelOf, type OptimizerEfforts, type OptimizerModel } from '../../shared/prompt-optimizer.ts'
import {
  REASONING_SEED_MODELS_PATH,
  type ReasoningSeedModelFilterDto,
  type ReasoningSeedProviderGroupDto,
} from '../../shared/seed-contracts.ts'
import type { SeedLocaleKey } from './locales.ts'
import { selectableEfforts } from '../reasoning.ts'
import {
  ADVISOR_DEFAULT_ENABLED_FIELD,
  DEFAULT_ADVISOR_DEFAULT_ENABLED,
  DEFAULT_HIDE_PLUGIN_README,
  DEFAULT_REASONING_SEED,
  HIDE_PLUGIN_README_FIELD,
  REASONING_SEED_FIELD,
  readConfigBoolean,
  type ConfigFormLike,
} from '../plugin-settings.ts'

type Translate = (key: SeedLocaleKey, params?: Record<string, string>) => string
type FilterView = 'summary' | 'page'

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

const pageStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  maxWidth: 880,
  minWidth: 0,
}

const introStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 13,
  lineHeight: '20px',
  margin: 0,
}

const noteStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  lineHeight: '18px',
  margin: 0,
}

const toolbarStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  minWidth: 0,
}

const toolbarActionsStyle: React.CSSProperties = {
  display: 'flex',
  gap: 6,
  justifyContent: 'flex-end',
}

const summaryStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  flex: 'none',
  fontSize: 12,
  lineHeight: '18px',
  paddingTop: 2,
  whiteSpace: 'nowrap',
}

const searchStyle: React.CSSProperties = {
  minWidth: 0,
  width: '100%',
}

const filterCardStyle: React.CSSProperties = {
  border: '1px solid var(--dsw-alias-border-secondary)',
  borderRadius: 'var(--dsw-radius-md)',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
  padding: 14,
}

const filterHeadStyle: React.CSSProperties = {
  alignItems: 'flex-start',
  display: 'flex',
  flexWrap: 'wrap',
  gap: 10,
  justifyContent: 'space-between',
  minWidth: 0,
}

const filterTextStyle: React.CSSProperties = {
  display: 'flex',
  flex: '1 1 320px',
  flexDirection: 'column',
  gap: 4,
  minWidth: 0,
}

const filterTitleStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
  fontSize: 15,
  fontWeight: 600,
  lineHeight: '22px',
  margin: 0,
}

const settingCardStyle: React.CSSProperties = {
  border: '1px solid var(--dsw-alias-border-secondary)',
  borderRadius: 'var(--dsw-radius-md)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '10px 12px',
}

const settingRowStyle: React.CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  gap: 16,
  justifyContent: 'space-between',
  minWidth: 0,
}

const settingTextStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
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
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
}

const groupStyle: React.CSSProperties = {
  borderTop: '1px solid var(--dsw-alias-border-secondary)',
  display: 'flex',
  flexDirection: 'column',
  gap: 3,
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
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
}

const modelRowStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  padding: '2px 0 2px 4px',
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
  borderTop: '1px solid var(--dsw-alias-border-secondary)',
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

function matchingGroups(groups: readonly ReasoningSeedProviderGroupDto[], query: string): readonly ReasoningSeedProviderGroupDto[] {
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

  return <div style={{ ...settingRowStyle, flexWrap: 'wrap', gap: 8 }}>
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

function OptimizerModelRow({ configForm, t, groups, loading, loadFailed }: Pick<SeedModelFilterProps, 'configForm' | 't'> & {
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
  const subscribe = useCallback((notify: () => void) => configForm?.subscribe(notify) ?? (() => {}), [configForm])
  const snapshot = useSyncExternalStore(subscribe, () => configForm?.getSnapshot(), () => undefined)
  const selected = optimizerModelOf(snapshot?.value?.[OPTIMIZER_FIELD])
  const provider = groups.find(group => group.id === selected?.provider)
  const model = provider?.models.find(row => row.id === selected?.model)
  const selectedId = selected && JSON.stringify([selected.provider, selected.model])
  const label = selected ? `${provider?.name ?? selected.provider} / ${model?.name ?? selected.model}` : t('optimizerChoose')
  const disabled = loading || loadFailed || saving !== undefined || !snapshot || snapshot.status !== 'ready' || !snapshot.writable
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
  const save = async (field: 'model' | 'effort', route: OptimizerModel | undefined) => {
    close()
    if (!configForm || !route || disabled) return
    if (field === 'model' && route.provider === selected?.provider && route.model === selected.model) return
    setFailed(undefined)
    setSaving(field)
    try {
      if (!await configForm.set(OPTIMIZER_FIELD, route)) setFailed(field)
    } catch {
      setFailed(field)
    } finally {
      setSaving(undefined)
    }
  }
  const modelRow = <div style={{ ...settingRowStyle, flexWrap: 'wrap', gap: 8 }}>
    <div style={{ ...settingTextStyle, flex: '1 1 280px' }}>
      <span style={settingLabelStyle}>{t('optimizerLabel')}</span>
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

function ConfigSwitchRow({
  configForm, field, fallback, label, hint, failedText,
}: {
  readonly configForm: ConfigFormLike<Record<string, unknown>> | undefined
  readonly field: string
  readonly fallback: boolean
  readonly label: string
  readonly hint: string
  readonly failedText: string
}): React.JSX.Element {
  const [checked, setChecked] = useState<boolean>(() => readConfigBoolean(configForm, field, fallback))
  const [writable, setWritable] = useState<boolean>(() => {
    try {
      return configForm?.getSnapshot().writable !== false
    } catch {
      return false
    }
  })
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (configForm === undefined) return
    const sync = (): void => {
      setChecked(readConfigBoolean(configForm, field, fallback))
      try {
        setWritable(configForm.getSnapshot().writable !== false)
      } catch {
        setWritable(false)
      }
    }
    sync()
    return configForm.subscribe(sync)
  }, [configForm, fallback, field])
  const toggle = useCallback((next: boolean): void => {
    if (configForm === undefined || saving) return
    setChecked(next)
    setSaving(true)
    setFailed(false)
    void (async () => {
      try {
        const accepted = await configForm.set(field, next)
        if (!mounted.current) return
        if (!accepted) {
          setChecked(readConfigBoolean(configForm, field, fallback))
          setFailed(true)
        }
      } catch {
        if (!mounted.current) return
        setChecked(readConfigBoolean(configForm, field, fallback))
        setFailed(true)
      } finally {
        if (mounted.current) setSaving(false)
      }
    })()
  }, [configForm, fallback, field, saving])
  return <div>
    <div style={settingRowStyle}>
      <div style={settingTextStyle}>
        <span style={settingLabelStyle}>{label}</span>
        <p style={settingHintStyle}>{hint}</p>
      </div>
      <Switch
        checked={checked}
        disabled={saving || writable === false || configForm === undefined}
        label={label}
        onChange={toggle}
      />
    </div>
    {failed && <p style={settingHintStyle} role="status">{failedText}</p>}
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

  const groups = snapshot?.groups ?? []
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

  const toggleGroup = useCallback((ids: readonly string[], enabled: boolean): void => {
    editDraft((next) => {
      for (const id of ids) { if (enabled) next.delete(id); else next.add(id) }
    })
  }, [editDraft])

  const selectAll = useCallback((): void => {
    editDraft((next) => { next.clear() })
  }, [editDraft])

  const selectNone = useCallback((): void => {
    editDraft((next) => { for (const id of allIds) next.add(id) })
  }, [allIds, editDraft])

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

  return <div style={pageStyle}>
    <section style={settingCardStyle}>
      <OptimizerModelRow configForm={configForm} t={t} groups={groups} loading={loading} loadFailed={loadError !== null} />
      <ConfigSwitchRow
        configForm={configForm}
        field={REASONING_SEED_FIELD}
        fallback={DEFAULT_REASONING_SEED}
        label={t('seedDefaultLabel')}
        hint={t('seedDefaultHint')}
        failedText={t('configSaveFailed')}
      />
      <ConfigSwitchRow
        configForm={configForm}
        field={ADVISOR_DEFAULT_ENABLED_FIELD}
        fallback={DEFAULT_ADVISOR_DEFAULT_ENABLED}
        label={t('advisorDefaultLabel')}
        hint={t('advisorDefaultHint')}
        failedText={t('configSaveFailed')}
      />
      <ConfigSwitchRow
        configForm={configForm}
        field={HIDE_PLUGIN_README_FIELD}
        fallback={DEFAULT_HIDE_PLUGIN_README}
        label={t('readmeHideLabel')}
        hint={t('readmeHideHint')}
        failedText={t('configSaveFailed')}
      />
      {configForm === undefined && <p style={settingHintStyle} role="status">{t('configUnavailable')}</p>}
    </section>
    <section style={filterCardStyle}>
      <div style={filterHeadStyle}>
        <div style={filterTextStyle}>
          <h3 style={filterTitleStyle}>{t('filterTitle')}</h3>
          <p style={introStyle}>{t('filterIntro')}</p>
          <p style={noteStyle}>{t('filterNote')}</p>
        </div>
        {!loading && loadError === null && snapshot !== null && <span style={summaryStyle}>
          {t('filterSummary', { enabled: String(enabledCount), total: String(allIds.size) })}
        </span>}
      </div>
      {loading && <p style={statusStyle} role="status">{t('filterLoading')}</p>}
      {!loading && loadError !== null && <div style={failureStyle} role="alert">
        <span>{t('filterLoadFailed')}</span>
        <span>{loadError}</span>
        <span><Button variant="outline" size="sm" onClick={() => { setReload((value) => value + 1) }}>{t('filterRetry')}</Button></span>
      </div>}
      {!loading && loadError === null && snapshot !== null && <>
        <div style={toolbarStyle}>
          <Input
            style={searchStyle}
            type="search"
            value={query}
            placeholder={t('filterSearch')}
            aria-label={t('filterSearch')}
            onChange={(event) => { setQuery(event.target.value) }}
          />
          <div style={toolbarActionsStyle}>
            <Button variant="ghost" size="sm" disabled={saving || dirty} onClick={() => { setReload((value) => value + 1) }}>{t('filterRefresh')}</Button>
            <Button variant="outline" size="sm" disabled={saving || allIds.size === 0} onClick={selectAll}>{t('filterAll')}</Button>
            <Button variant="outline" size="sm" disabled={saving || allIds.size === 0} onClick={selectNone}>{t('filterNone')}</Button>
          </div>
        </div>
        {failures.length > 0 && <div style={failureStyle} role="status">
          {failures.map((failure) => <span key={failure.id}>{t('filterFailure', { provider: failure.name, message: failure.message })}</span>)}
        </div>}
        {allIds.size === 0 && <p style={statusStyle}>{t('filterNoModels')}</p>}
        {allIds.size > 0 && visibleGroups.length === 0 && <p style={statusStyle}>{t('filterNoMatch')}</p>}
        {visibleGroups.length > 0 && <div style={groupsStyle}>
          {visibleGroups.map((group) => {
            const ids = group.models.map((model) => model.id)
            const checked = ids.reduce((count, id) => count + (draft.has(id) ? 0 : 1), 0)
            return <section key={group.id} style={groupStyle}>
              <div style={groupHeadStyle}>
                <Checkbox
                  checked={checked === ids.length}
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
          <Button variant="primary" size="sm" disabled={saving || !dirty || allIds.size === 0} onClick={save}>
            {saving ? t('filterSaving') : t('filterSave')}
          </Button>
        </div>
      </>}
    </section>
  </div>
}
