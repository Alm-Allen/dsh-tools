import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { SelectorTrigger } from '../settings-components.tsx'
import { ModelLogo, modelBrandMark } from '../ModelLogo.tsx'
import type { BrandMarkKey } from '../model-brand/brand-svg.ts'
import type { UsageRange, UsageStatsDto } from '../../shared/usage-stats.ts'
import { loadUsageStats, usageStatsErrorMessage } from './api.ts'
import type { UsageStatsLocaleKey } from './locales.ts'
import {
  buildUsageDistribution, buildUsageDistributionSlices, buildUsageView, collectUsageModelGroups,
  effectiveUsageModelSelection, filterUsageModelGroups, formatAxisTick, formatShortDateLabel, formatTokenMetric,
  resolveUsageDisplay, toggleUsageModelSelection, usageTickIndexes, type UsageDistributionMetric, type UsageDistributionMode, type UsageDistributionSlice,
  type UsageModelOption,
} from './model.ts'
import { USAGE_STATS_CSS } from './styles.ts'

export interface UsageModelCatalogGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly { readonly id: string; readonly name?: string }[]
}

export interface UsageModelCatalogState {
  readonly value: { readonly groups: readonly UsageModelCatalogGroup[] } | null
  readonly status: string
  readonly error: string | null
}

export interface UsageModelCatalogStore {
  subscribe(callback: () => void): () => void
  getSnapshot(): UsageModelCatalogState
}

const EMPTY_MODEL_CATALOG_STATE: UsageModelCatalogState = { value: null, status: 'idle', error: null }
const EMPTY_MODEL_CATALOG_GROUPS: readonly UsageModelCatalogGroup[] = []

function pieSlicePath(offset: number, share: number): string {
  const center = 90
  const radius = 76
  const start = offset * Math.PI * 2 - Math.PI / 2
  const middle = start + share * Math.PI
  const end = start + share * Math.PI * 2
  const pointAt = (angle: number): string => {
    const x = (center + radius * Math.cos(angle)).toFixed(3)
    const y = (center + radius * Math.sin(angle)).toFixed(3)
    return `${x} ${y}`
  }
  // 固定拆成两段小弧，扇区占比变化时路径命令保持一致，浏览器才能平滑过渡
  return `M ${center} ${center} L ${pointAt(start)} A ${radius} ${radius} 0 0 1 ${pointAt(middle)} A ${radius} ${radius} 0 0 1 ${pointAt(end)} Z`
}

function distributionValueText(value: number, metric: UsageDistributionMetric): string {
  if (metric === 'requests') return value.toLocaleString()
  const formatted = formatTokenMetric(value)
  return formatted.unit === '' ? formatted.value : `${formatted.value} ${formatted.unit}`
}

function distributionSliceLabel(
  slice: UsageDistributionSlice,
  mode: UsageDistributionMode,
  providerNames: ReadonlyMap<string, string>,
  modelNames: ReadonlyMap<string, string>,
  otherLabel: string,
): string {
  if (slice.isOther) return otherLabel
  if (mode === 'provider') return providerNames.get(slice.key) ?? slice.key
  const names = slice.modelIds.map(id => modelNames.get(id) ?? id).sort((left, right) => left.length - right.length || left.localeCompare(right))
  return names[0] ?? slice.key
}

export function distributionSliceMark(
  slice: UsageDistributionSlice,
  mode: UsageDistributionMode,
  groups: readonly UsageModelCatalogGroup[],
  modelNames: ReadonlyMap<string, string>,
  label: string,
): BrandMarkKey | null {
  if (slice.isOther) return null
  if (mode === 'provider') {
    const group = groups.find(group => group.id === slice.key)
    // 供应商只按自己的 id/name 认品牌，不能从旗下模型推断，否则会显示成模型 Logo
    return modelBrandMark(group?.id ?? slice.key, group?.name ?? label)
  }
  for (const modelId of slice.modelIds) {
    const mark = modelBrandMark(modelId, modelNames.get(modelId))
    if (mark !== null) return mark
  }
  return null
}

type Translate = (key: UsageStatsLocaleKey, params?: Record<string, string>) => string

export interface UsageStatsInitialState {
  readonly range: UsageRange
  readonly data: UsageStatsDto
}

export interface UsageStatsSettingsProps {
  readonly t: Translate
  /** 仅用于静态渲染验证；正常槽位挂载没有这份初始快照 */
  readonly initialState?: UsageStatsInitialState
  readonly loadUsageStats?: (range: UsageRange, signal?: AbortSignal) => Promise<UsageStatsDto>
  readonly modelCatalog?: UsageModelCatalogStore
  readonly pickModelGroups?: (groups: readonly UsageModelCatalogGroup[]) => readonly UsageModelCatalogGroup[]
  readonly loadModelCatalog?: () => void
}

interface RangeOption {
  readonly value: UsageRange
  readonly labelKey: UsageStatsLocaleKey
}

const RANGE_OPTIONS: readonly RangeOption[] = [
  { value: '24h', labelKey: 'today' },
  { value: '7d', labelKey: 'sevenDays' },
  { value: '30d', labelKey: 'thirtyDays' },
]

function optionName(options: readonly UsageModelOption[], key: string): string | undefined {
  const option = options.find(option => option.key === key)
  return option === undefined ? undefined : option.name ?? option.model
}

export function UsageStatsSettings({
  t,
  initialState,
  loadUsageStats: loadUsage = loadUsageStats,
  modelCatalog,
  pickModelGroups,
  loadModelCatalog,
}: UsageStatsSettingsProps): React.JSX.Element {
  const initialRange = initialState?.range ?? '30d'
  const [range, setRange] = useState<UsageRange>(initialRange)
  const [data, setData] = useState<UsageStatsDto | null>(initialState?.data ?? null)
  const [dataRange, setDataRange] = useState<UsageRange | null>(initialState?.data === undefined ? null : initialRange)
  const [loading, setLoading] = useState(initialState?.data === undefined)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [selectedModelKeys, setSelectedModelKeys] = useState<ReadonlySet<string> | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [tipVisible, setTipVisible] = useState(false)
  const [distributionMode, setDistributionMode] = useState<UsageDistributionMode>('model')
  const [distributionMetric, setDistributionMetric] = useState<UsageDistributionMetric>('tokens')
  const [distributionHover, setDistributionHover] = useState<string | null>(null)
  const showTip = (index: number): void => {
    setActiveIndex(index)
    setTipVisible(true)
  }
  const barRefs = useRef<Array<HTMLButtonElement | null>>([])
  const subscribeModelCatalog = useCallback((notify: () => void) => modelCatalog?.subscribe(notify) ?? (() => undefined), [modelCatalog])
  const getModelCatalogSnapshot = useCallback(() => modelCatalog?.getSnapshot() ?? EMPTY_MODEL_CATALOG_STATE, [modelCatalog])
  const catalogState = useSyncExternalStore(subscribeModelCatalog, getModelCatalogSnapshot, getModelCatalogSnapshot)

  useEffect(() => {
    loadModelCatalog?.()
  }, [loadModelCatalog])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setLoading(true)
    setLoadError(null)
    setTipVisible(false)
    setFilterOpen(false)
    setSearchQuery('')
    setDistributionHover(null)
    void loadUsage(range, controller.signal).then((next) => {
      if (!active) return
      setData(next)
      setDataRange(range)
      setLoading(false)
    }, (error: unknown) => {
      if (!active) return
      setLoadError(usageStatsErrorMessage(error))
      setLoading(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [range, reloadToken, loadUsage])

  const { data: currentData, range: displayedRange } = resolveUsageDisplay(data, dataRange, range)
  const modelGroups = useMemo(() => currentData === null ? [] : collectUsageModelGroups(currentData), [currentData])
  const catalogGroups = catalogState.value?.groups ?? EMPTY_MODEL_CATALOG_GROUPS
  const orderedCatalogGroups = useMemo(
    () => pickModelGroups === undefined ? catalogGroups : pickModelGroups(catalogGroups),
    [catalogGroups, pickModelGroups],
  )
  const providerNames = useMemo(() => new Map(orderedCatalogGroups.map(group => [group.id, group.name])), [orderedCatalogGroups])
  const modelNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const group of orderedCatalogGroups) for (const model of group.models) if (model.name) names.set(model.id, model.name)
    return names
  }, [orderedCatalogGroups])
  const namedModelGroups = useMemo(() => {
    const orderMap = new Map(orderedCatalogGroups.map((group, index) => [group.id, index]))
    return modelGroups
      .map((group, index) => ({
        ...group,
        name: providerNames.get(group.provider) ?? group.provider,
        models: group.models.map(option => ({ ...option, name: modelNames.get(option.model) ?? option.model })),
        order: orderMap.get(group.provider) ?? orderedCatalogGroups.length + index,
      }))
      .sort((left, right) => left.order - right.order)
      .map(({ order, ...group }) => group)
  }, [modelGroups, orderedCatalogGroups, providerNames, modelNames])
  const allModelOptions = useMemo(() => namedModelGroups.flatMap(group => group.models), [namedModelGroups])
  const allModelKeys = useMemo(() => new Set(allModelOptions.map(option => option.key)), [allModelOptions])
  const effectiveSelection = useMemo(
    () => effectiveUsageModelSelection(allModelKeys, selectedModelKeys),
    [allModelKeys, selectedModelKeys],
  )
  const filteredGroups = useMemo(() => filterUsageModelGroups(namedModelGroups, searchQuery), [namedModelGroups, searchQuery])
  const modelMenuItems = useMemo<MenuEntry[]>(() => {
    const entries: MenuEntry[] = []
    for (const group of filteredGroups) {
      entries.push({ type: 'label', id: 'provider:' + group.provider, text: group.name ?? group.provider })
      for (const option of group.models) {
        const mark = modelBrandMark(option.model, option.name)
        entries.push({ id: option.key, label: option.name ?? option.model, icon: mark === null ? undefined : <ModelLogo mark={mark} size={18} /> })
      }
    }
    return entries
  }, [filteredGroups])
  const view = useMemo(() => currentData === null ? null : buildUsageView(currentData, effectiveSelection), [currentData, effectiveSelection])

  let modelFilterLabel = t('allModels')
  if (effectiveSelection !== null) {
    if (effectiveSelection.size === 1) modelFilterLabel = optionName(allModelOptions, [...effectiveSelection][0] ?? '') ?? t('allModels')
    else modelFilterLabel = t('selectedModels', { count: String(effectiveSelection.size) })
  }
  const singleSelectedOption = effectiveSelection !== null && effectiveSelection.size === 1
    ? allModelOptions.find(option => effectiveSelection.has(option.key))
    : undefined
  const selectedModelMark = singleSelectedOption === undefined ? null : modelBrandMark(singleSelectedOption.model, singleSelectedOption.name)

  const handleToggleFilter = (): void => {
    if (allModelOptions.length === 0) return
    if (!filterOpen) setSearchQuery('')
    setFilterOpen(value => !value)
  }
  const handleToggleModel = (key: string): void => {
    setSelectedModelKeys(toggleUsageModelSelection(allModelKeys, effectiveSelection, key))
  }
  const handleReload = (): void => {
    setLoadError(null)
    setLoading(true)
    setReloadToken(value => value + 1)
  }
  const handleBarKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key === 'Escape' && tipVisible) {
      event.stopPropagation()
      setTipVisible(false)
      return
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const lastIndex = (view?.points.length ?? 1) - 1
    let nextIndex = index
    if (event.key === 'ArrowLeft') nextIndex = Math.max(0, index - 1)
    if (event.key === 'ArrowRight') nextIndex = Math.min(lastIndex, index + 1)
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = lastIndex
    barRefs.current[nextIndex]?.focus()
  }

  const summary = view?.summary
  const hasRequests = summary !== undefined && summary.requests > 0
  const hasReported = summary !== undefined && summary.reported > 0
  const hasTokens = summary !== undefined && summary.total > 0
  const tokenMetric = hasRequests && !hasReported ? { value: '—', unit: '' } : formatTokenMetric(summary?.total ?? 0)
  const ticks = usageTickIndexes(displayedRange, view?.points.length ?? 0)
  const activePoint = view?.points[activeIndex] ?? null
  const missingPoint = activePoint !== null && activePoint.requests > 0 && activePoint.reported === 0
  const activeSide = view !== null && (activeIndex + 0.5) / view.points.length > 0.5 ? 'left' : 'right'
  const activePlotStyle = view === null || view.points.length === 0
    ? undefined
    : ({ '--dsh-usage-cursor': `${((activeIndex + 0.5) / view.points.length) * 100}%` } as CSSProperties)

  const effectiveDistributionMetric: UsageDistributionMetric = distributionMetric === 'tokens' && !hasTokens ? 'requests' : distributionMetric
  const distributionItems = useMemo(
    () => currentData === null ? [] : buildUsageDistribution(currentData, effectiveSelection, distributionMode),
    [currentData, effectiveSelection, distributionMode],
  )
  const distributionSlices = useMemo(
    () => buildUsageDistributionSlices(distributionItems, effectiveDistributionMetric),
    [distributionItems, effectiveDistributionMetric],
  )
  const distributionRows = useMemo(() => distributionSlices.map(slice => {
    const label = distributionSliceLabel(slice, distributionMode, providerNames, modelNames, t('distributionOther'))
    return { ...slice, label, mark: distributionSliceMark(slice, distributionMode, orderedCatalogGroups, modelNames, label) }
  }), [distributionSlices, distributionMode, providerNames, modelNames, orderedCatalogGroups, t])
  const distributionHovered = distributionRows.find(row => row.key === distributionHover) ?? null
  const distributionTotal = effectiveDistributionMetric === 'tokens' ? summary?.total ?? 0 : summary?.requests ?? 0
  let distributionOffset = 0
  const distributionSegments = distributionRows.map((row, index) => {
    const offset = distributionOffset
    distributionOffset += row.share
    return { ...row, index, offset }
  })
  const singleDistributionSegment = distributionSegments.filter(segment => segment.share > 0).length === 1

  const handleDistributionSelect = (slice: UsageDistributionSlice): void => {
    const next = new Set(slice.pairKeys)
    const allSelected = next.size === allModelKeys.size && [...next].every(key => allModelKeys.has(key))
    setSelectedModelKeys(allSelected ? null : next)
    setDistributionHover(null)
  }

  return (
    <div className="dsh-usage-root" aria-busy={loading} data-usage-stats>
      <style>{USAGE_STATS_CSS}</style>
      <h2 className="dsh-usage-visually-hidden">{t('title')}</h2>
      <div className="dsh-usage-overview-range">
        <Menu
          open={filterOpen}
          onClose={() => { setFilterOpen(false); setSearchQuery('') }}
          anchor={<SelectorTrigger label={modelFilterLabel} open={filterOpen} ariaLabel={modelFilterLabel} leading={<ModelLogo mark={selectedModelMark} size={18} />}
            disabled={allModelOptions.length === 0} onClick={handleToggleFilter} />}
          items={modelMenuItems}
          selectedIds={allModelOptions.filter(option => effectiveSelection === null || effectiveSelection.has(option.key)).map(option => option.key)}
          onSelect={handleToggleModel}
          search={{ value: searchQuery, onChange: setSearchQuery, label: t('searchPlaceholder'), clearLabel: t('searchClear'), emptyMessage: t('noModels') }}
          maxVisibleRows={10}
          minWidthFromAnchor
          portal
          className="dsh-usage-model-filter"
          listClassName="dsh-usage-model-menu"
        />
        <div className="dsh-usage-toolbar-right">
          <div className="dsh-usage-range-control" role="group" aria-label={t('rangeLabel')}>
            {RANGE_OPTIONS.map(option => (
              <button key={option.value} type="button" aria-pressed={range === option.value}
                onClick={() => {
                  if (range === option.value) return
                  setLoading(true)
                  setLoadError(null)
                  setRange(option.value)
                  setActiveIndex(0)
                  setTipVisible(false)
                }}>
                {t(option.labelKey)}
              </button>
            ))}
          </div>
          <button type="button" className="dsh-usage-refresh" disabled={loading}
            onClick={handleReload}>
            {loading ? t('refreshing') : t('refresh')}
          </button>
        </div>
      </div>
      {loading && currentData !== null && <span className="dsh-usage-visually-hidden" role="status">{t('refreshing')}</span>}

      {currentData === null && (
        loading
          ? <div className="dsh-usage-state" role="status">{t('loading')}</div>
          : <div className="dsh-usage-state" role="alert">
              <span>{t('loadFailed', { message: loadError ?? '' })}</span>
              <button type="button" className="dsh-usage-retry" onClick={handleReload}>{t('retry')}</button>
            </div>
      )}

      {currentData !== null && view !== null && summary !== undefined && (
        <>
          {loadError !== null && <p className="dsh-usage-error" role="alert">{t('loadFailed', { message: loadError })}</p>}
          <section className="dsh-usage-group" aria-label={t('summaryLabel')}>
            <div className="dsh-usage-card dsh-usage-overview-card">
              <div className="dsh-usage-metrics" aria-live="polite">
                <div className="dsh-usage-metric">
                  <span className="dsh-usage-metric-label">{t('requests')}</span>
                  <span className="dsh-usage-metric-value">
                    <span data-usage-metric="requests">{summary.requests.toLocaleString()}</span>
                    <span className="dsh-usage-metric-unit">{t('requestsUnit')}</span>
                  </span>
                </div>
                <div className="dsh-usage-metric">
                  <span className="dsh-usage-metric-label">{t('cacheRate')}</span>
                  <span className="dsh-usage-metric-value">
                    <span data-usage-metric="cache">{summary.cacheRate === null ? '—' : (summary.cacheRate * 100).toFixed(1)}</span>
                    {summary.cacheRate !== null && <span className="dsh-usage-metric-unit">%</span>}
                  </span>
                </div>
                <div className="dsh-usage-metric">
                  <span className="dsh-usage-metric-label">{t('tokens')}</span>
                  <span className="dsh-usage-metric-value">
                    <span data-usage-metric="tokens">{tokenMetric.value}</span>
                    <span className="dsh-usage-metric-unit">{tokenMetric.unit}</span>
                  </span>
                </div>
                <div className="dsh-usage-metric">
                  <span className="dsh-usage-metric-label">{t('avgDuration')}</span>
                  <span className="dsh-usage-metric-value">
                    <span data-usage-metric="avg">{summary.averageDurationMs === null ? '—' : (summary.averageDurationMs / 1000).toFixed(2)}</span>
                    {summary.averageDurationMs !== null && <span className="dsh-usage-metric-unit">{t('secondsUnit')}</span>}
                  </span>
                </div>
              </div>
            </div>
          </section>

          <section className="dsh-usage-group" aria-label={t('trendLabel')}>
            {!hasRequests && (
              <div className="dsh-usage-state" role="status">
                <strong>{t('noData')}</strong>
                <span>{t('noDataHint')}</span>
              </div>
            )}
            {hasRequests && !hasReported && <div className="dsh-usage-state" role="status">{t('noUsageTrend')}</div>}
            {hasRequests && hasReported && !hasTokens && <div className="dsh-usage-state" role="status">{t('noTokenUsage')}</div>}
            {hasRequests && hasReported && hasTokens && (
              <div className="dsh-usage-card dsh-usage-trend-card">
                <div className="dsh-usage-trend-total">{t('tokensLabel')}<strong>{summary.total.toLocaleString()}</strong></div>
                <div className="dsh-usage-chart-wrap">
                  <div className="dsh-usage-chart-scale" aria-hidden="true">
                    <span>{formatAxisTick(view.axisMax, view.axisMax)}</span>
                    <span>{formatAxisTick(view.axisMax / 2, view.axisMax)}</span>
                    <span>0</span>
                  </div>
                  <div className={`dsh-usage-chart-plot ${tipVisible ? 'active' : ''}`} data-side={activeSide} style={activePlotStyle}>
                    <div className="dsh-usage-chart-bars" role="group" aria-label={t('chartBarsLabel')}
                      onMouseLeave={() => { setTipVisible(false) }}
                      onBlur={(event) => {
                        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
                        setTipVisible(false)
                      }}>
                      {view.points.map((point, index) => {
                        const height = point.total / view.axisMax * 100
                        const barHeight = point.total > 0 ? `max(4px, ${height}%)` : '0px'
                        const label = formatShortDateLabel(point.label, displayedRange)
                        return (
                          <button key={point.index} type="button" className="dsh-usage-chart-button"
                            ref={(element) => { barRefs.current[index] = element }} tabIndex={index === 0 ? 0 : -1}
                            aria-label={point.requests > 0 && point.reported === 0 ? t('missingBar', { label: point.label }) : t('barAria', {
                              label: point.label, total: point.total.toLocaleString(), hit: point.hit.toLocaleString(),
                              miss: point.input.toLocaleString(), output: point.output.toLocaleString(),
                            })}
                            onMouseEnter={() => { showTip(index) }} onFocus={() => { showTip(index) }}
                            onClick={() => { showTip(index) }}
                            onKeyDown={(event) => { handleBarKeyDown(event, index) }}>
                            <span className="dsh-usage-chart-bar" style={{ height: barHeight, animationDelay: `${index * 6}ms` }}>
                              <span className="dsh-usage-color-hit" style={{ flexGrow: point.hit, flexBasis: 0 }} />
                              <span className="dsh-usage-color-miss" style={{ flexGrow: point.input, flexBasis: 0 }} />
                              <span className="dsh-usage-color-out" style={{ flexGrow: point.output, flexBasis: 0 }} />
                            </span>
                            {ticks.includes(index) && (
                              <span className="dsh-usage-chart-label">{label}</span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                    <div className="dsh-usage-chart-guide" />
                    {activePoint !== null && (
                      <div className="dsh-usage-chart-tip" aria-hidden="true">
                        <div className="dsh-usage-tip-head">
                          <span>{activePoint.label}</span>
                          <span>{missingPoint ? '—' : activePoint.total.toLocaleString()}</span>
                        </div>
                        <div className="dsh-usage-tip-row">
                          <span className="dsh-usage-tip-label"><i className="dsh-usage-swatch dsh-usage-color-hit" />{t('hitLabel')}</span>
                          <span>{missingPoint ? '—' : activePoint.hit.toLocaleString()}</span>
                        </div>
                        <div className="dsh-usage-tip-row">
                          <span className="dsh-usage-tip-label"><i className="dsh-usage-swatch dsh-usage-color-miss" />{t('missLabel')}</span>
                          <span>{missingPoint ? '—' : activePoint.input.toLocaleString()}</span>
                        </div>
                        <div className="dsh-usage-tip-row">
                          <span className="dsh-usage-tip-label"><i className="dsh-usage-swatch dsh-usage-color-out" />{t('outputLabel')}</span>
                          <span>{missingPoint ? '—' : activePoint.output.toLocaleString()}</span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>

          {hasRequests && distributionRows.length > 0 && (
            <section className="dsh-usage-group" aria-label={t('distributionTitle')}>
              <div className="dsh-usage-card dsh-usage-distribution-card">
                <div className="dsh-usage-distribution-head">
                  <h3 className="dsh-usage-distribution-title">{t('distributionTitle')}</h3>
                  <div className="dsh-usage-distribution-controls">
                    <div className="dsh-usage-range-control" role="group" aria-label={t('distributionModeLabel')}>
                      <button type="button" aria-pressed={distributionMode === 'model'}
                        onClick={() => { setDistributionMode('model'); setDistributionHover(null) }}>{t('byModel')}</button>
                      <button type="button" aria-pressed={distributionMode === 'provider'}
                        onClick={() => { setDistributionMode('provider'); setDistributionHover(null) }}>{t('byProvider')}</button>
                    </div>
                    <div className="dsh-usage-range-control" role="group" aria-label={t('distributionMetricLabel')}>
                      <button type="button" aria-pressed={effectiveDistributionMetric === 'tokens'} disabled={!hasTokens}
                        onClick={() => { setDistributionMetric('tokens'); setDistributionHover(null) }}>{t('distributionTokens')}</button>
                      <button type="button" aria-pressed={effectiveDistributionMetric === 'requests'}
                        onClick={() => { setDistributionMetric('requests'); setDistributionHover(null) }}>{t('distributionRequests')}</button>
                    </div>
                  </div>
                </div>
                <div className="dsh-usage-distribution-body" onMouseLeave={() => setDistributionHover(null)}>
                  <div className="dsh-usage-pie">
                    <svg viewBox="0 0 180 180" role="img" aria-label={t('distributionTitle')}>
                      {distributionSegments.map(segment => segment.share > 0 && (
                        <path key={segment.key}
                          className={`dsh-usage-pie-slice dsh-usage-distribution-color-${segment.index}${singleDistributionSegment ? ' is-full' : ''}${distributionHover === segment.key ? ' is-active' : ''}${distributionHover !== null && distributionHover !== segment.key ? ' is-dim' : ''}`}
                          d={pieSlicePath(segment.offset, segment.share)}
                          role="button" tabIndex={0}
                          aria-label={t('distributionAria', { name: segment.label, value: distributionValueText(segment.value, effectiveDistributionMetric), share: (segment.share * 100).toFixed(1) + '%' })}
                          onMouseEnter={() => setDistributionHover(segment.key)}
                          onFocus={() => setDistributionHover(segment.key)}
                          onBlur={() => setDistributionHover(null)}
                          onClick={() => handleDistributionSelect(segment)}
                          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); handleDistributionSelect(segment) } }}
                        />
                      ))}
                    </svg>
                    <div className="dsh-usage-pie-caption" aria-hidden="true">
                      {distributionHovered === null ? (<>
                        <span>{t('distributionTotal')}</span>
                        <strong>{distributionValueText(distributionTotal, effectiveDistributionMetric)}</strong>
                      </>) : (<>
                        <span>{distributionHovered.label}</span>
                        <strong>{(distributionHovered.share * 100).toFixed(1)}%</strong>
                      </>)}
                    </div>
                  </div>
                  <div className="dsh-usage-distribution-legend" aria-label={t('distributionTitle')}>
                    {distributionSegments.map(segment => (
                      <button key={segment.key} type="button"
                        className={`dsh-usage-legend-row dsh-usage-distribution-color-${segment.index}${distributionHover === segment.key ? ' is-active' : ''}`}
                        title={t('distributionSelect', { name: segment.label })}
                        onMouseEnter={() => setDistributionHover(segment.key)}
                        onFocus={() => setDistributionHover(segment.key)}
                        onBlur={() => setDistributionHover(null)}
                        onClick={() => handleDistributionSelect(segment)}>
                        <span className="dsh-usage-legend-name"><ModelLogo mark={segment.mark} size={16} /><span className="dsh-usage-legend-name-text">{segment.label}</span></span>
                        <span className="dsh-usage-legend-share">{(segment.share * 100).toFixed(1)}%</span>
                        <span className="dsh-usage-legend-value">{distributionValueText(segment.value, effectiveDistributionMetric)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          )}
        </>
      )}

    </div>
  )
}
