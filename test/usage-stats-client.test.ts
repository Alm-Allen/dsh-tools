import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Menu: vi.fn(({ anchor }: { anchor: unknown }) => anchor),
  IconChevronDownOutlineRegular: () => null,
  IconInfoOutlineRegular: () => null,
  Tag: 'span',
  Tooltip: ({ children }: { children: unknown }) => children,
}))
import type { UsageStatsDto } from '../src/shared/usage-stats.ts'
import { buildUsageStatsUrl, loadUsageStats, usageStatsErrorMessage } from '../src/client/usage-stats/api.ts'
import { en, zh, type UsageStatsLocaleKey } from '../src/client/usage-stats/locales.ts'
import {
  buildUsageDistribution, buildUsageDistributionSlices, buildUsageView, collectUsageModelGroups,
  effectiveUsageModelSelection, filterUsageModelGroups, formatAxisTick, formatShortDateLabel, formatTokenMetric,
  resolveUsageDisplay, toggleUsageModelSelection, usageDistributionKey, usageModelKey, usageTickIndexes,
} from '../src/client/usage-stats/model.ts'
import { USAGE_STATS_CSS } from '../src/client/usage-stats/styles.ts'
import { UsageStatsIcon } from '../src/client/usage-stats/UsageStatsIcon.tsx'
import { UsageStatsSettings, distributionSliceMark, type UsageStatsSettingsProps } from '../src/client/usage-stats/UsageStatsSettings.tsx'

const t: UsageStatsSettingsProps['t'] = (key: UsageStatsLocaleKey, params) => zh[key].replace(/\{(\w+)\}/g, (match, name: string) => params?.[name] ?? match)

const dto: UsageStatsDto = {
  labels: ['2026-01-01', '2026-01-02'],
  buckets: [
    { index: 0, provider: 'deepseek', model: 'chat', requests: 2, durationMs: 1000, input: 100, hit: 300, output: 50, reported: 2 },
    { index: 0, provider: 'anthropic', model: 'default', requests: 1, durationMs: 2000, input: 10, hit: 0, output: 5, reported: 1 },
    { index: 1, provider: 'deepseek', model: 'chat', requests: 1, durationMs: 500, input: 20, hit: 80, output: 10, reported: 1 },
  ],
}

describe('usage stats client model', () => {
  it('aggregates sparse buckets by index and computes counts, cache rate and average duration', () => {
    const view = buildUsageView(dto)
    expect(view.points).toHaveLength(2)
    expect(view.points[0]).toMatchObject({ requests: 3, durationMs: 3000, reported: 3, input: 110, hit: 300, output: 55, total: 465 })
    expect(view.points[1]).toMatchObject({ requests: 1, durationMs: 500, reported: 1, input: 20, hit: 80, output: 10, total: 110 })
    expect(view.summary).toMatchObject({ requests: 4, durationMs: 3500, reported: 4, input: 130, hit: 380, output: 65, total: 575 })
    expect(view.summary.cacheRate).toBeCloseTo(380 / 510)
    expect(view.summary.averageDurationMs).toBe(875)
    expect(view.maxTotal).toBe(465)
    expect(view.axisMax).toBe(500)
  })

  it('filters all aggregates to the selected provider/model pairs', () => {
    const selected = new Set([usageModelKey('deepseek', 'chat')])
    const view = buildUsageView(dto, selected)
    expect(view.summary).toMatchObject({ requests: 3, durationMs: 1500, reported: 3, input: 120, hit: 380, output: 60, total: 560 })
    expect(view.summary.cacheRate).toBeCloseTo(380 / 500)
    expect(view.summary.averageDurationMs).toBe(500)
    expect(view.points[0]?.total).toBe(450)
  })

  it('keeps missing usage distinguishable from no requests without dividing by zero', () => {
    const missing = buildUsageView({
      labels: ['2026-01-01'],
      buckets: [{ index: 0, provider: 'p', model: 'm', requests: 2, durationMs: 400, input: 0, hit: 0, output: 0, reported: 0 }],
    })
    expect(missing.summary).toMatchObject({ requests: 2, reported: 0, total: 0, cacheRate: null })
    expect(missing.summary.averageDurationMs).toBe(200)
    const empty = buildUsageView({ labels: ['2026-01-01'], buckets: [] })
    expect(empty.summary).toMatchObject({ requests: 0, reported: 0, total: 0, cacheRate: null, averageDurationMs: null })
    expect(empty.axisMax).toBe(0)
  })

  it('keeps exact provider attribution and merges only equivalent model ids', () => {
    const distributionDto: UsageStatsDto = { labels: ['2026-01-01'], buckets: [
      { index: 0, provider: 'deepseek-account', model: 'DeepSeek-V3.1', requests: 100, durationMs: 1000, input: 50, hit: 50, output: 20, reported: 100 },
      { index: 0, provider: 'qoder', model: 'DeepSeek-V3-1-2025-08-21', requests: 10, durationMs: 100, input: 5, hit: 5, output: 10, reported: 10 },
      { index: 0, provider: 'deepseek-account', model: 'DeepSeek-V4-Pro', requests: 50, durationMs: 500, input: 10, hit: 10, output: 5, reported: 50 },
      { index: 0, provider: 'qoder', model: 'DeepSeek-V4.1-Flash', requests: 20, durationMs: 200, input: 0, hit: 0, output: 0, reported: 20 },
    ] }
    const byProvider = buildUsageDistribution(distributionDto, null, 'provider')
    expect(byProvider.map(item => item.key)).toEqual(['deepseek-account', 'qoder'])
    expect(byProvider[0]).toMatchObject({ requests: 150, tokens: 145 })
    const byModel = buildUsageDistribution(distributionDto, null, 'model')
    const merged = byModel.find(item => item.key === usageDistributionKey('model', 'qoder', 'DeepSeek-V3-1-2025-08-21'))
    expect(merged).toMatchObject({ requests: 110, tokens: 140 })
    expect(merged?.pairKeys).toHaveLength(2)
    expect(byModel).toHaveLength(3)
    expect(usageDistributionKey('model', 'a', 'deepseek-v3.1')).toBe(usageDistributionKey('model', 'b', 'DeepSeek-V3-1-2025-08-21'))
    expect(usageDistributionKey('model', 'a', 'deepseek-v3.1')).not.toBe(usageDistributionKey('model', 'a', 'deepseek-v2'))
    const slices = buildUsageDistributionSlices(byModel, 'tokens', 2)
    expect(slices).toHaveLength(3)
    expect(slices[2]?.isOther).toBe(true)
    expect(slices.reduce((sum, item) => sum + item.share, 0)).toBeCloseTo(1)
  })

  it('maps a versionless model id to the newest version available at each time bucket', () => {
    const distributionDto: UsageStatsDto = { labels: ['2026-01-01', '2026-01-02', '2026-01-03'], buckets: [
      { index: 0, provider: 'workbuddy-subscription', model: 'deepseek-v4.1-flash', requests: 10, durationMs: 100, input: 5, hit: 5, output: 1, reported: 10 },
      { index: 0, provider: 'deepseek-account', model: 'DeepSeek-Flash', requests: 3, durationMs: 30, input: 1, hit: 1, output: 1, reported: 3 },
      { index: 0, provider: 'some-provider', model: 'claude-sonnet-4-5', requests: 7, durationMs: 70, input: 1, hit: 1, output: 1, reported: 7 },
      { index: 0, provider: 'some-provider', model: 'claude-sonnet', requests: 2, durationMs: 20, input: 1, hit: 1, output: 1, reported: 2 },
      { index: 1, provider: 'workbuddy-subscription', model: 'deepseek-v4.2-flash', requests: 20, durationMs: 200, input: 8, hit: 2, output: 2, reported: 20 },
      { index: 1, provider: 'deepseek-account', model: 'DeepSeek-Flash', requests: 4, durationMs: 40, input: 1, hit: 1, output: 1, reported: 4 },
      { index: 2, provider: 'deepseek-account', model: 'DeepSeek-Flash', requests: 5, durationMs: 50, input: 1, hit: 1, output: 1, reported: 5 },
    ] }
    const byModel = buildUsageDistribution(distributionDto, null, 'model')
    const beforeUpgrade = byModel.find(item => item.modelIds.includes('deepseek-v4.1-flash'))
    expect(beforeUpgrade).toMatchObject({ requests: 17 })
    expect(beforeUpgrade?.modelIds).toEqual(expect.arrayContaining(['deepseek-v4.1-flash', 'DeepSeek-Flash']))
    const afterUpgrade = byModel.find(item => item.modelIds.includes('deepseek-v4.2-flash'))
    expect(afterUpgrade).toMatchObject({ requests: 25 })
    expect(afterUpgrade?.modelIds).toEqual(expect.arrayContaining(['deepseek-v4.2-flash', 'DeepSeek-Flash']))
    const sonnet = byModel.find(item => item.modelIds.includes('claude-sonnet-4-5'))
    expect(sonnet).toMatchObject({ requests: 9 })
    expect(sonnet?.modelIds).toEqual(expect.arrayContaining(['claude-sonnet-4-5', 'claude-sonnet']))
    expect(byModel).toHaveLength(3)
  })

  it('uses the only known version of a family as the baseline for a short visible window', () => {
    const distributionDto: UsageStatsDto = { labels: ['2026-01-01', '2026-01-02'], buckets: [
      { index: 1, provider: 'workbuddy-subscription', model: 'deepseek-v4.1-flash', requests: 10, durationMs: 100, input: 5, hit: 5, output: 1, reported: 10 },
      { index: 1, provider: 'deepseek-account', model: 'DeepSeek-Flash', requests: 3, durationMs: 30, input: 1, hit: 1, output: 1, reported: 3 },
    ] }
    const byModel = buildUsageDistribution(distributionDto, null, 'model')
    expect(byModel).toHaveLength(1)
    expect(byModel[0]).toMatchObject({ requests: 13, modelIds: expect.arrayContaining(['deepseek-v4.1-flash', 'DeepSeek-Flash']) })
  })

  it('groups provider/model options and searches across both provider and model terms', () => {
    const groups = collectUsageModelGroups(dto)
    expect(groups.map(group => group.provider)).toEqual(['deepseek', 'anthropic'])
    expect(groups[0]?.models.map(option => option.model)).toEqual(['chat'])
    expect(groups[1]?.models.map(option => option.model)).toEqual(['default'])
    expect(filterUsageModelGroups(groups, ' ANTHROPIC   default ').map(group => group.provider)).toEqual(['anthropic'])
    expect(filterUsageModelGroups(groups, 'deepseek chat')[0]?.models.map(option => option.model)).toEqual(['chat'])
    expect(filterUsageModelGroups(groups, 'nothing')).toEqual([])
    expect(filterUsageModelGroups(groups, '   ')).toBe(groups)
  })

  it('keeps at least one model selected and uses null as the all-models sentinel', () => {
    const all = new Set(['a', 'b', 'c'])
    expect(toggleUsageModelSelection(all, null, 'a')).toEqual(new Set(['b', 'c']))
    expect(toggleUsageModelSelection(all, new Set(['b', 'c']), 'c')).toEqual(new Set(['b']))
    const one = new Set(['b'])
    expect(toggleUsageModelSelection(all, one, 'b')).toBe(one)
    expect(toggleUsageModelSelection(all, new Set(['b', 'c']), 'a')).toBeNull()
    expect(effectiveUsageModelSelection(all, new Set(['missing']))).toBeNull()
    expect(effectiveUsageModelSelection(all, new Set(['b', 'missing']))).toEqual(new Set(['b']))
  })

  it('formats token, axis and date labels from real data rather than fixed values', () => {
    expect(formatTokenMetric(999)).toEqual({ value: '999', unit: '' })
    expect(formatTokenMetric(2_000)).toEqual({ value: '2', unit: 'K' })
    expect(formatTokenMetric(1_500_000)).toEqual({ value: '1.50', unit: 'M' })
    expect(formatTokenMetric(1_500_000_000)).toEqual({ value: '1.50', unit: 'B' })
    expect(formatAxisTick(2_500, 5_000)).toBe('2.5K')
    expect(formatAxisTick(0, 5_000)).toBe('0')
    expect(formatShortDateLabel('2026-12-04', '7d')).toBe('12/4')
    expect(formatShortDateLabel('04:00', '24h')).toBe('04:00')
    expect(formatShortDateLabel('not-a-date', '30d')).toBe('not-a-date')
    expect(usageTickIndexes('24h', 24)).toEqual([0, 4, 8, 12, 16, 20])
    expect(usageTickIndexes('7d', 7)).toEqual([0, 3, 6])
    expect(usageTickIndexes('30d', 30)).toEqual([0, 10, 19, 29])
  })

  it('keeps the loaded range and data visible until the next range arrives', () => {
    const displayed = resolveUsageDisplay(dto, '30d', '7d')
    expect(displayed.data).toBe(dto)
    expect(displayed.range).toBe('30d')
    expect(resolveUsageDisplay(null, null, '7d')).toEqual({ data: null, range: '7d' })
  })
})

describe('usage stats client API and view', () => {
  it('builds the range URL and validates the shared success envelope', async () => {
    expect(buildUsageStatsUrl('30d')).toBe('/api/dsh-tools/usage-stats?range=30d')
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, value: dto }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(loadUsageStats('7d')).resolves.toEqual(dto)
      expect(fetchMock).toHaveBeenCalledWith('/api/dsh-tools/usage-stats?range=7d', expect.objectContaining({ credentials: 'same-origin' }))
      expect(usageStatsErrorMessage({ message: 'boom' })).toBe('boom')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders the ready dashboard with localized headings, aria state, bars and the distribution card', () => {
    const html = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '7d', data: dto } }))
    expect(html).toContain(zh.requests)
    expect(html).toContain(zh.cacheRate)
    expect(html).toContain(zh.tokens)
    expect(html).toContain(zh.avgDuration)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain(zh.hitLabel)
    expect(html).toContain(zh.missLabel)
    expect(html).toContain(zh.outputLabel)
    expect(html).toContain(zh.distributionTitle)
    expect(html).toContain('dsh-usage-pie-slice')
    expect(html).not.toContain(' is-full')
    expect(html).toMatch(/d="M 90 90 L [^"]+ A 76 76 0 0 1 [^"]+ A 76 76 0 0 1 [^"]+ Z"/)
    expect(html).not.toContain('从工具箱启用时开始统计本机请求')
    expect(html).toContain('class="dsh-usage-chart-bar"')
    expect(html).toContain('height:max(4px,')
    expect(html).toContain('class="dsh-usage-chart-tip"')
    expect(html).toContain('aria-label="2026-01-01')
    expect(html).toContain(zh.allModels)
  })

  it('shows model brand logos in the usage model filter menu', () => {
    const logoDto: UsageStatsDto = { labels: ['2026-01-01'], buckets: [
      { index: 0, provider: 'openai-direct', model: 'gpt-5', requests: 1, durationMs: 100, input: 10, hit: 0, output: 0, reported: 1 },
      { index: 0, provider: 'deepseek-account', model: 'deepseek-v4.1-flash', requests: 1, durationMs: 100, input: 10, hit: 0, output: 0, reported: 1 },
      { index: 0, provider: 'relayone', model: 'unclaimed-model', requests: 1, durationMs: 100, input: 10, hit: 0, output: 0, reported: 1 },
    ] }
    const html = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '7d', data: logoDto } }))
    const menu = vi.mocked(Menu).mock.calls.at(-1)![0] as { items?: readonly { id?: string; icon?: ReactNode }[] }
    const byId = new Map((menu.items ?? []).map(item => [item.id, item]))
    expect(renderToStaticMarkup(byId.get(usageModelKey('openai-direct', 'gpt-5'))?.icon)).toContain('data-model-logo="openai"')
    expect(renderToStaticMarkup(byId.get(usageModelKey('deepseek-account', 'deepseek-v4.1-flash'))?.icon)).toContain('data-model-logo="deepseek"')
    expect(byId.get(usageModelKey('relayone', 'unclaimed-model'))?.icon).toBeUndefined()
    expect(html).toContain('dsh-usage-legend-name-text')
    expect((html.match(/data-model-logo=/g) ?? [])).toHaveLength(2)
    expect(html).not.toContain('dsh-usage-legend-dot')
    expect(html).toContain('dsh-usage-legend-row dsh-usage-distribution-color-0')
    expect(html).toContain('dsh-usage-legend-row dsh-usage-distribution-color-1')
  })

  it('does not use model brand logos for provider legend rows', () => {
    const providerSlice = { key: 'mossbridge', requests: 10, tokens: 100, pairKeys: [], modelIds: ['gpt-6.3-astra'], value: 100, share: 1, isOther: false }
    const groups = [{ id: 'mossbridge', name: 'MOSSBRIDGE', models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }] }]
    expect(distributionSliceMark(providerSlice, 'provider', groups, new Map(), 'MOSSBRIDGE')).toBeNull()
    expect(distributionSliceMark(providerSlice, 'model', groups, new Map([['gpt-6.3-astra', 'GPT-6.3-Astra']]), 'GPT-6.3-Astra')).toBe('openai')
  })

  it('renders loading, empty and missing-usage states without inventing values', () => {
    const loadingHtml = renderToStaticMarkup(createElement(UsageStatsSettings, { t }))
    expect(loadingHtml).toContain(zh.loading)
    const emptyHtml = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '30d', data: { labels: [], buckets: [] } } }))
    expect(emptyHtml).toContain(zh.noData)
    expect(emptyHtml).toContain(zh.noDataHint)
    const missingHtml = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '24h', data: {
      labels: Array.from({ length: 24 }, (_, index) => `${String(index).padStart(2, '0')}:00`),
      buckets: [{ index: 3, provider: 'p', model: 'm', requests: 2, durationMs: 400, input: 0, hit: 0, output: 0, reported: 0 }],
    } } }))
    expect(missingHtml).not.toContain('dsh-usage-notice')
    expect(missingHtml).toContain('data-usage-metric="tokens">—</span>')
    expect(missingHtml).toContain(zh.noUsageTrend)
  })

  it('keeps zero-value bars mounted so their height can transition when data arrives', () => {
    const html = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '7d', data: {
      labels: ['2026-01-01', '2026-01-02'],
      buckets: [{ index: 0, provider: 'deepseek', model: 'chat', requests: 1, durationMs: 100, input: 0, hit: 10, output: 0, reported: 1 }],
    } } }))
    expect(html.match(/class="dsh-usage-chart-bar"/g)).toHaveLength(2)
    expect(html).toContain('height:0px')
  })

  it('keeps responsive, reduced-motion and token-based styling in the page stylesheet', () => {
    expect(USAGE_STATS_CSS).toContain('@container (max-width:480px)')
    expect(USAGE_STATS_CSS).toContain('@media (prefers-reduced-motion:reduce)')
    expect(USAGE_STATS_CSS).toContain('--dsw-alias-chart-messages')
    expect(USAGE_STATS_CSS).toContain('dsh-usage-pie-slice')
    expect(USAGE_STATS_CSS).toContain('grid-template-columns:minmax(0,1fr) max-content max-content')
    expect(USAGE_STATS_CSS).toContain('grid-template-columns:subgrid')
    expect(USAGE_STATS_CSS).toContain('color:color-mix(in srgb,var(--dsh-usage-distribution-color) 58%,var(--dsw-alias-label-primary))')
    expect(USAGE_STATS_CSS).not.toContain('dsh-usage-legend-dot')
    expect(USAGE_STATS_CSS).toContain('.dsh-usage-pie-slice.is-full{stroke:none}')
    expect(USAGE_STATS_CSS).toContain('dsh-usage-legend-share,.dsh-usage-legend-value{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}')
    expect(USAGE_STATS_CSS).toContain('transition:height .32s')
    expect(USAGE_STATS_CSS).toContain('transition:flex-grow .32s')
    expect(USAGE_STATS_CSS).toContain('transition:d .32s')
    expect(USAGE_STATS_CSS).toContain('.dsh-usage-pie-slice,.dsh-usage-legend-row{transition:none!important}')
    expect(USAGE_STATS_CSS).toContain('@keyframes dsh-usage-grow')
    expect(USAGE_STATS_CSS).toContain('.dsh-usage-chart-bar{animation:dsh-usage-grow')
    expect(USAGE_STATS_CSS).toContain('.dsh-usage-chart-bar{animation:none!important}')
    expect(USAGE_STATS_CSS).not.toContain('dsh-usage-chart-enter')
    expect(USAGE_STATS_CSS).not.toContain('.dsh-usage-footer')
    expect(USAGE_STATS_CSS).not.toContain('#9edcff')
  })

  it('renders a seamless full-circle slice with the same two-arc path structure', () => {
    const singleHtml = renderToStaticMarkup(createElement(UsageStatsSettings, { t, initialState: { range: '24h', data: {
      labels: ['00:00'],
      buckets: [{ index: 0, provider: 'deepseek', model: 'chat', requests: 1, durationMs: 100, input: 10, hit: 90, output: 5, reported: 1 }],
    } } }))
    expect(singleHtml).toContain('d="M 90 90 L 90.000 14.000 A 76 76 0 0 1 90.000 166.000 A 76 76 0 0 1 90.000 14.000 Z"')
    expect(singleHtml).toContain('dsh-usage-pie-slice dsh-usage-distribution-color-0 is-full')
  })

  it('uses the exact required navigation labels and a usable settings icon', () => {
    expect(zh.nav).toBe('用量统计')
    expect(en.nav).toBe('Usage statistics')
    const icon = renderToStaticMarkup(createElement(UsageStatsIcon, { size: 16, active: true }))
    expect(icon).toContain('width="16"')
    expect(icon).toContain('data-active="true"')
    expect(icon).toContain('stroke-width="1.3"')
    expect(icon).toContain('M1.75 8.25h2.25l1.45-3.6L8 12.25l1.7-4.15h4.55')
    expect(icon).not.toContain('<rect')
  })
})
