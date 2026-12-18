import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import {
  Button,
  IconCheckOutlineRegular,
  IconChevronRightOutlineRegular,
  Input,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { ADVISOR_STATE_PATH, type AdvisorRoute, type AdvisorStateDto } from '../../shared/advisor-contracts.ts'
import { selectableEfforts } from '../reasoning.ts'
import type { AdvisorLocaleKey } from './locales.ts'

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

type ProviderGroup = ModelDirectoryState['groups'][number]
type CatalogModel = ProviderGroup['models'][number]
type Translate = (key: AdvisorLocaleKey, params?: Record<string, string>) => string
type AdvisorPatch = { enabled?: boolean; selection?: AdvisorRoute | null; default?: boolean }
type AdvisorUpdate = (patch: AdvisorPatch, onSaved?: () => void) => void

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

// 原生模型菜单已包裹可滚动区域，详情和模型列表不再各自截留滚轮
const paneStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  outline: 'none',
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
const effortRowStyle: React.CSSProperties = {
  width: '100%', height: 34, padding: '0 8px', gap: 6, fontSize: 13, lineHeight: '20px', fontWeight: 400, textAlign: 'start',
}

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
const modelsStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 2 }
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
  const [saving, setSaving] = useState<AdvisorPatch | null>(null)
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
  const update = useCallback<AdvisorUpdate>((patch, onSaved) => {
    setSaving(patch)
    void api.write(sessionId, patch).then((value) => {
      rememberAdvisorState(value)
      if (mounted.current) setState(value)
      window.dispatchEvent(new CustomEvent('dsh-advisor-changed', { detail: value }))
      if (mounted.current) onSaved?.()
    }, (error: unknown) => {
      if (mounted.current) reportFailure(t('failed', { message: error instanceof Error ? error.message : String(error) }))
    }).finally(() => { if (mounted.current) setSaving(null) })
  }, [api, reportFailure, sessionId, t])
  return { state, failed, pending: saving !== null, saving, update }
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

interface AdvisorMenuControls extends Pick<AdvisorPaneProps, 'locked' | 'dismiss' | 't'> {
  effortOpen: boolean
  setEffortOpen: (open: boolean) => void
  saving: AdvisorPatch | null
  update: AdvisorUpdate
}

function AdvisorEffort({
  selection, reasoning, effortOpen, setEffortOpen, locked, saving, update, dismiss, t,
}: AdvisorMenuControls & {
  selection: AdvisorRoute
  reasoning: NonNullable<CatalogModel['reasoning']>
}): React.JSX.Element {
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const returning = useRef(false)
  const disabled = locked || saving !== null
  const { provider, model } = selection
  const current = selection.reasoningEffort ?? reasoning.defaultEffort
  const choices: { effort: string | undefined; label: string }[] = []
  if (reasoning.defaultEffort === undefined) choices.push({ effort: undefined, label: t('defaultReasoning') })
  for (const effort of selectableEfforts(provider, reasoning)) {
    choices.push({ effort: effort.id, label: effort.name })
  }
  const label = choices.find(choice => choice.effort === current)?.label ?? current

  useClientLayoutEffect(() => {
    if (effortOpen && menu.current) {
      const target = menu.current.querySelector<HTMLButtonElement>('button[aria-checked="true"]:enabled')
        ?? menu.current.querySelector<HTMLButtonElement>('button:enabled')
        ?? menu.current
      target.focus()
    }
    if (!effortOpen && returning.current && !disabled) {
      returning.current = false
      trigger.current?.focus()
    }
  }, [effortOpen, disabled])

  if (!effortOpen) return <Button ref={trigger} role="menuitem" aria-haspopup="menu" style={effortRowStyle}
    disabled={disabled} onClick={() => setEffortOpen(true)} onKeyDown={event => {
      if (event.key !== 'Tab' || event.shiftKey || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setEffortOpen(true)
    }}>
    <span style={{ flex: 'none' }}>{t('reasoning')}</span>
    <span style={{ ...summaryLabelStyle, textAlign: 'end', color: summaryValueStyle.color }} title={label}>{label}</span>
    <span style={summaryChevronStyle}><IconChevronRightOutlineRegular size={12} aria-hidden="true" /></span>
  </Button>

  return <div ref={menu} role="menu" aria-label={t('reasoning')} aria-busy={saving !== null} tabIndex={-1} style={paneStyle}
    onKeyDown={event => {
      // 上下键由父菜单处理，详情页的 Tab 和 Escape 则需要先在本层消费
      if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Tab')) return
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape' || event.shiftKey) {
        returning.current = true
        setEffortOpen(false)
        return
      }
      event.currentTarget.querySelector<HTMLButtonElement>('button:focus')?.click()
    }}>
    {choices.map(({ effort, label }) => {
      const checked = effort === current
      const busy = saving?.selection != null && saving.selection.reasoningEffort === effort
      return <Button key={effort === undefined ? 'default' : `effort:${effort}`} role="menuitemradio" aria-checked={checked}
        style={effortRowStyle} disabled={disabled} onClick={() => {
          if (checked) return dismiss()
          update({ selection: effort === undefined ? { provider, model } : { provider, model, reasoningEffort: effort } }, () => {
            if (menu.current) dismiss()
          })
        }}>
        <span style={optionNameStyle} title={label}>{label}</span>
        <span style={{ display: 'inline-flex', flex: '0 0 14px' }}>
          {busy ? <StateDot state="ongoing" /> : checked ? <IconCheckOutlineRegular size={14} aria-hidden="true" /> : null}
        </span>
      </Button>
    })}
  </div>
}

/** 模型菜单详情页：顾问开关、模型列表和推理等级都在平台菜单面板内。 */
export function AdvisorMenuPane(props: AdvisorPaneProps): React.JSX.Element {
  const { sessionId, locked, reportFailure, t } = props
  const api = props.api ?? advisorApi
  const { state, failed, saving, update } = useAdvisorState(sessionId, api, reportFailure, t)
  const [effortOpen, setEffortOpen] = useState(false)
  const directory = useSyncExternalStore((cb) => props.directory.subscribe(cb), () => props.directory.getSnapshot(), () => props.directory.getSnapshot())
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => { props.load() }, [props.load])
  // ModelSelect focuses the tabIndex=-1 menu surface after a drill when no child took
  // focus; that paints its focus-visible outline around the whole detail card. Take
  // focus with an outlined-none descendant first, which its contains() check accepts.
  useClientLayoutEffect(() => { rootRef.current?.focus({ preventScroll: true }) }, [])
  const changeEffortPane = (open: boolean) => {
    // 保存中返回时摘要按钮仍不可聚焦，先让详情页接收后续按键
    if (!open && (locked || saving !== null)) rootRef.current?.focus({ preventScroll: true })
    setEffortOpen(open)
  }
  return <div ref={rootRef} tabIndex={-1} style={paneStyle}>
    {state === null || state.sessionId !== sessionId
      ? <p style={statusStyle}>{failed ? t('unavailable') : t('loading')}</p>
      : <AdvisorMenuContent state={state} directory={directory} locked={locked} saving={saving} update={update}
          effortOpen={effortOpen} setEffortOpen={changeEffortPane} dismiss={props.dismiss} t={t} />}
  </div>
}

export function AdvisorMenuContent({ state, directory, ...controls }: AdvisorMenuControls & {
  state: Pick<AdvisorStateDto, 'enabled' | 'selection'>
  directory: ModelDirectoryState
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const { locked, saving, update, t } = controls
  const disabled = locked || saving !== null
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
  const reasoning = selectedModel?.reasoning
  const effort = state.enabled && selected && reasoning && reasoning.efforts.length > 0
    ? <AdvisorEffort {...controls} selection={selected} reasoning={reasoning} />
    : null
  const overview = (!controls.effortOpen || effort === null) && <>
    <div style={rowStyle}>
      <span style={rowLabelStyle}>{t('label')}</span>
      <Switch
        checked={state.enabled}
        disabled={disabled}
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
                style={{ ...optionStyle, color: checked ? 'var(--dsw-alias-brand-primary)' : undefined, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 }}
                aria-pressed={checked}
                disabled={disabled}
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
    </>}
  </>
  return <>{overview}{effort}</>
}
