import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  IconCheckOutlineRegular,
  IconChevronRightOutlineRegular,
  Input,
  SegmentedControl,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { ADVISOR_STATE_PATH, type AdvisorRoute, type AdvisorStateDto } from '../../shared/advisor-contracts.ts'
import type { AdvisorLocaleKey } from './locales.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

type ProviderGroup = ModelDirectoryState['groups'][number]
type CatalogModel = ProviderGroup['models'][number]
type ReasoningEffort = NonNullable<CatalogModel['reasoning']>['efforts'][number]
type Translate = (key: AdvisorLocaleKey, params?: Record<string, string>) => string
type AdvisorPatch = { enabled?: boolean; selection?: AdvisorRoute | null; default?: boolean }
type AdvisorUpdate = (patch: AdvisorPatch) => void

export const ADVISOR_MENU_PANE_KEY = 'advisor'

/** 模型菜单关闭时整块卸载；记住同 Session 的最近状态，重开时直接显示，不再先闪加载态 */
const advisorStateCache = new Map<string, AdvisorStateDto>()

function rememberAdvisorState(state: AdvisorStateDto): AdvisorStateDto {
  advisorStateCache.set(state.sessionId, state)
  return state
}

const summaryStyle: React.CSSProperties = {
  alignItems: 'center',
  background: 'transparent',
  border: 0,
  borderRadius: 'var(--dsw-radius-md)',
  boxSizing: 'border-box',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  display: 'flex',
  fontFamily: 'inherit',
  fontSize: 13,
  fontWeight: 400,
  gap: 6,
  height: 34,
  lineHeight: '20px',
  padding: '0 8px',
  textAlign: 'start',
  width: '100%',
}

const summaryLabelStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const summaryValueStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  flex: 'none',
  maxWidth: 150,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const summaryChevronStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  display: 'inline-flex',
  flex: 'none',
  height: 12,
  width: 12,
}

const paneStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  maxHeight: 'min(58vh, 440px)',
  minWidth: 0,
  outline: 'none',
  overflow: 'auto',
  paddingBottom: 4,
}

const rowStyle: React.CSSProperties = {
  alignItems: 'center',
  borderRadius: 'var(--dsw-radius-md)',
  color: 'var(--dsw-alias-label-primary)',
  display: 'flex',
  fontSize: 13,
  gap: 16,
  justifyContent: 'space-between',
  lineHeight: '20px',
  minHeight: 34,
  padding: '0 8px',
  position: 'relative',
}

const rowLabelStyle: React.CSSProperties = { minWidth: 0, overflowWrap: 'anywhere' }
const rowValueStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', flex: 'none' }

const descriptionStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  fontSize: 12,
  lineHeight: '18px',
  margin: 0,
  overflowWrap: 'anywhere',
  padding: '4px 8px 8px',
}

const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', minWidth: 0, padding: '2px 8px 8px' }
const sectionHeadStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', padding: '4px 0' }
const searchStyle: React.CSSProperties = { marginBottom: 6, width: '100%' }
const statusStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: '4px 0', padding: '0 2px' }
const modelsStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 240, overflow: 'auto', overscrollBehavior: 'contain' }
const groupStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }
const groupTitleStyle: React.CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, fontWeight: 500, lineHeight: '18px', padding: '8px 8px 3px' }

const optionStyle: React.CSSProperties = {
  alignItems: 'center',
  background: 'transparent',
  border: 0,
  borderRadius: 'var(--dsw-radius-sm)',
  boxSizing: 'border-box',
  color: 'var(--dsw-alias-label-primary)',
  cursor: 'pointer',
  display: 'flex',
  fontFamily: 'inherit',
  fontSize: 13,
  gap: 8,
  lineHeight: '20px',
  minHeight: 30,
  padding: '0 8px',
  textAlign: 'start',
  width: '100%',
}

const optionNameStyle: React.CSSProperties = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const optionCheckStyle: React.CSSProperties = { color: 'var(--dsw-alias-brand-primary)', display: 'inline-flex', flex: 'none' }

export interface AdvisorDirectoryStore {
  subscribe(callback: () => void): () => void
  getSnapshot(): ModelDirectoryState
}

export interface AdvisorInjected {
  sessionId: string
  directory: AdvisorDirectoryStore
  load: () => void
}

export interface AdvisorMenuPaneRef {
  key: string
  title: string
}

export interface AdvisorSummaryProps extends AdvisorInjected {
  locked: boolean
  reportFailure: (message: string) => void
  t: Translate
  openPane?: (pane: AdvisorMenuPaneRef) => void
  api?: AdvisorApi
}

export interface AdvisorPaneProps extends AdvisorInjected {
  locked: boolean
  dismiss: () => void
  reportFailure: (message: string) => void
  t: Translate
  api?: AdvisorApi
}

export interface AdvisorApi {
  read(sessionId: string): Promise<AdvisorStateDto>
  write(sessionId: string, patch: AdvisorPatch): Promise<AdvisorStateDto>
}

async function call(url: string, init?: RequestInit): Promise<AdvisorStateDto> {
  const response = await fetch(url, { ...init, credentials: 'same-origin' })
  const envelope = await response.json().catch(() => null) as { ok?: boolean; value?: AdvisorStateDto } | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) throw new Error(`HTTP ${response.status}`)
  return envelope.value
}

export const advisorApi: AdvisorApi = {
  read: (sessionId) => call(`${ADVISOR_STATE_PATH}?session=${encodeURIComponent(sessionId)}`),
  write: (sessionId, patch) => call(ADVISOR_STATE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, ...patch }),
  }),
}

function useAdvisorState(
  sessionId: string,
  api: AdvisorApi,
  reportFailure: (message: string) => void,
  t: Translate,
) {
  const [state, setState] = useState<AdvisorStateDto | null>(() => advisorStateCache.get(sessionId) ?? null)
  const [failed, setFailed] = useState(false)
  const [pending, setPending] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    let cancelled = false
    setState(advisorStateCache.get(sessionId) ?? null)
    setFailed(false)
    void api.read(sessionId).then((value) => {
      rememberAdvisorState(value)
      if (!cancelled) setState(value)
    }, () => {
      if (!cancelled) setFailed(true)
    })
    return () => { cancelled = true }
  }, [api, sessionId])
  useEffect(() => {
    const changed = (event: Event): void => {
      const next = (event as CustomEvent<AdvisorStateDto>).detail
      if (next?.sessionId === sessionId) setState(rememberAdvisorState(next))
    }
    window.addEventListener('dsh-advisor-changed', changed)
    return () => window.removeEventListener('dsh-advisor-changed', changed)
  }, [sessionId])
  const update = useCallback((patch: AdvisorPatch): void => {
    setPending(true)
    void api.write(sessionId, patch).then((value) => {
      rememberAdvisorState(value)
      if (mounted.current) setState(value)
      window.dispatchEvent(new CustomEvent('dsh-advisor-changed', { detail: value }))
    }, (error: unknown) => {
      if (mounted.current) reportFailure(t('failed', { message: error instanceof Error ? error.message : String(error) }))
    }).finally(() => { if (mounted.current) setPending(false) })
  }, [api, reportFailure, sessionId, t])
  return { state, failed, pending, update }
}

/** 模型菜单根行：只显示当前顾问状态，详情在原生菜单面板里编辑。 */
export function AdvisorMenuSummary(props: AdvisorSummaryProps): React.JSX.Element | null {
  const { sessionId, locked, t } = props
  const api = props.api ?? advisorApi
  const { state, failed, pending } = useAdvisorState(sessionId, api, props.reportFailure, t)
  useEffect(() => { props.load() }, [props.load])
  if (props.openPane === undefined) return null
  const current = state?.sessionId === sessionId ? state : null
  const value = current === null
    ? failed ? t('unavailableSummary') : t('loadingSummary')
    : !current.enabled ? t('off') : current.selection === null ? t('none') : current.selection.model
  const unavailable = current === null
  return <button
    type="button"
    role="menuitem"
    style={{ ...summaryStyle, ...(locked || pending || unavailable ? { cursor: 'default', opacity: 0.5 } : {}) }}
    data-model-menu-pane={ADVISOR_MENU_PANE_KEY}
    aria-busy={unavailable && !failed ? true : undefined}
    disabled={locked || pending || unavailable}
    onClick={() => { props.openPane?.({ key: ADVISOR_MENU_PANE_KEY, title: t('label') }) }}
  >
    <span style={summaryLabelStyle}>{t('label')}</span>
    <span style={summaryValueStyle} title={value}>{value}</span>
    <span style={summaryChevronStyle}><IconChevronRightOutlineRegular aria-hidden="true" /></span>
  </button>
}

function AdvisorEffort({
  selection, model, locked, pending, update, t,
}: {
  selection: AdvisorRoute
  model: CatalogModel | undefined
  locked: boolean
  pending: boolean
  update: AdvisorUpdate
  t: Translate
}): React.JSX.Element | null {
  const id = useId()
  const efforts = model?.reasoning?.efforts ?? []
  if (efforts.length === 0) return null
  const defaultEffort = model?.reasoning?.defaultEffort
  const useDefaultChoice = defaultEffort === undefined
  const options = [
    ...(useDefaultChoice ? [{ value: 'default', label: t('defaultReasoning') }] : []),
    ...efforts.map((effort: ReasoningEffort) => ({ value: effort.id, label: effort.name })),
  ]
  const value = useDefaultChoice && selection.reasoningEffort === undefined
    ? 'default'
    : selection.reasoningEffort ?? defaultEffort ?? efforts[0]!.id
  if (options.length === 1) {
    return <div style={rowStyle}>
      <span style={rowLabelStyle}>{t('reasoning')}</span>
      <span style={rowValueStyle}>{options[0]!.label}</span>
    </div>
  }
  return <section style={sectionStyle}>
    <div style={sectionHeadStyle}>{t('reasoning')}</div>
    <SegmentedControl
      id={id}
      value={value}
      options={options}
      onChange={(next) => {
        update({
          selection: next === 'default'
            ? { provider: selection.provider, model: selection.model }
            : { provider: selection.provider, model: selection.model, reasoningEffort: next },
        })
      }}
      label={t('reasoning')}
      disabled={locked || pending}
    />
  </section>
}

/** 模型菜单详情页：顾问开关、模型列表和推理等级都在平台菜单面板内。 */
export function AdvisorMenuPane(props: AdvisorPaneProps): React.JSX.Element {
  const { sessionId, locked, reportFailure, t } = props
  const api = props.api ?? advisorApi
  const { state, failed, pending, update } = useAdvisorState(sessionId, api, reportFailure, t)
  const [query, setQuery] = useState('')
  const directory = useSyncExternalStore((cb) => props.directory.subscribe(cb), () => props.directory.getSnapshot(), () => props.directory.getSnapshot())
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => { props.load() }, [props.load])
  // ModelSelect focuses the tabIndex=-1 menu surface after a drill when no child took
  // focus; that paints its focus-visible outline around the whole detail card. Take
  // focus with an outlined-none descendant first, which its contains() check accepts.
  useClientLayoutEffect(() => { rootRef.current?.focus({ preventScroll: true }) }, [])
  if (state === null || state.sessionId !== sessionId) {
    return <div ref={rootRef} tabIndex={-1} style={paneStyle}>
      <p style={statusStyle}>{failed ? t('unavailable') : t('loading')}</p>
    </div>
  }
  const selected = state.selection
  const selectedModel = selected === null
    ? undefined
    : directory.groups.find((group: ProviderGroup) => group.id === selected.provider)?.models.find((model: CatalogModel) => model.id === selected.model)
  const normalizedQuery = query.trim().toLowerCase()
  const visibleGroups = directory.groups.map((group: ProviderGroup) => ({
    ...group,
    models: group.models.filter((model: CatalogModel) => normalizedQuery === ''
      || `${group.name} ${model.name} ${model.id}`.toLowerCase().includes(normalizedQuery)),
  })).filter((group: ProviderGroup) => group.models.length > 0)
  const totalModels = directory.groups.reduce((count, group: ProviderGroup) => count + group.models.length, 0)
  const loadingModels = directory.status === 'loading' && totalModels === 0
  return <div ref={rootRef} tabIndex={-1} style={paneStyle}>
    <div style={rowStyle}>
      <span style={rowLabelStyle}>{t('label')}</span>
      <Switch
        checked={state.enabled}
        disabled={locked || pending}
        label={t('label')}
        onChange={(enabled) => { update({ enabled }) }}
      />
    </div>
    <p style={descriptionStyle}>{t('privacy')}</p>
    {state.enabled && <>
      <section style={sectionStyle}>
        <div style={sectionHeadStyle}>{t('model')}</div>
        {totalModels > 4 && <Input
          style={searchStyle}
          type="search"
          value={query}
          placeholder={t('search')}
          aria-label={t('search')}
          onChange={(event) => { setQuery(event.target.value) }}
        />}
        {loadingModels && <p style={statusStyle}>{t('loadingModels')}</p>}
        {!loadingModels && visibleGroups.length === 0 && <p style={statusStyle}>{t('empty')}</p>}
        {visibleGroups.length > 0 && <div style={modelsStyle}>
          {visibleGroups.map((group: ProviderGroup) => <div style={groupStyle} key={group.id}>
            <div style={groupTitleStyle}>{group.name}</div>
            {group.models.map((model: CatalogModel) => {
              const checked = selected !== null && selected.provider === group.id && selected.model === model.id
              return <button
                key={model.id}
                type="button"
                style={{ ...optionStyle, color: checked ? 'var(--dsw-alias-brand-primary)' : undefined, cursor: locked || pending ? 'default' : 'pointer', opacity: locked || pending ? 0.5 : undefined }}
                aria-pressed={checked}
                disabled={locked || pending}
                onClick={() => {
                  update({
                    selection: {
                      provider: group.id,
                      model: model.id,
                      ...(model.reasoning?.defaultEffort === undefined
                        ? {}
                        : { reasoningEffort: model.reasoning.defaultEffort }),
                    },
                  })
                }}
              >
                <span style={optionNameStyle}>{model.name}</span>
                {checked && <span style={optionCheckStyle}><IconCheckOutlineRegular aria-hidden="true" /></span>}
              </button>
            })}
          </div>)}
        </div>}
      </section>
      {selected !== null && <AdvisorEffort
        selection={selected}
        model={selectedModel}
        locked={locked}
        pending={pending}
        update={update}
        t={t}
      />}
    </>}
  </div>
}
