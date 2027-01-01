import type { UsageRange, UsageStatsDto } from '../../shared/usage-stats.ts'
import { canonicalAdvisorModel } from '../../shared/advisor-model-match.ts'

export interface UsageModelOption {
  readonly key: string
  readonly provider: string
  readonly model: string
  readonly name?: string
}

export interface UsageModelGroup {
  readonly provider: string
  readonly name?: string
  readonly models: readonly UsageModelOption[]
}

export interface UsagePoint {
  index: number
  label: string
  requests: number
  durationMs: number
  reported: number
  input: number
  hit: number
  output: number
  total: number
}

export interface UsageSummary {
  readonly requests: number
  readonly durationMs: number
  readonly reported: number
  readonly input: number
  readonly hit: number
  readonly output: number
  readonly total: number
  readonly cacheRate: number | null
  readonly averageDurationMs: number | null
}

export interface UsageView {
  readonly points: readonly UsagePoint[]
  readonly summary: UsageSummary
  readonly maxTotal: number
  readonly axisMax: number
}

export interface TokenMetric {
  readonly value: string
  readonly unit: string
}

export type UsageDistributionMode = 'provider' | 'model'
export type UsageDistributionMetric = 'tokens' | 'requests'

export interface UsageDistributionItem {
  readonly key: string
  readonly requests: number
  readonly tokens: number
  readonly pairKeys: readonly string[]
  readonly modelIds: readonly string[]
}

export interface UsageDistributionSlice extends UsageDistributionItem {
  readonly value: number
  readonly share: number
  readonly isOther: boolean
}

export function usageModelKey(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

export function usageDistributionKey(mode: UsageDistributionMode, provider: string, model: string): string {
  if (mode === 'provider') return provider
  return canonicalAdvisorModel(model) || 'raw:' + model.trim().toLocaleLowerCase()
}

function usageDistributionFamilyKey(model: string): string | undefined {
  const canonical = canonicalAdvisorModel(model)
  if (canonical === '') return undefined
  return canonical.replace(/v?\d+/g, '').replace(/[^\p{L}\p{N}]/gu, '')
}

function usageDistributionVersionParts(model: string): readonly number[] {
  const matched = model.match(/\d+(?:[._-]\d+)*/)
  if (matched === null) return []
  return matched[0].split(/[._-]/).map(Number)
}

function compareUsageDistributionVersions(left: readonly number[], right: readonly number[]): number {
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

export function buildUsageDistribution(
  dto: UsageStatsDto,
  selectedKeys: ReadonlySet<string> | null,
  mode: UsageDistributionMode,
): readonly UsageDistributionItem[] {
  const groupMap = new Map<string, { requests: number; tokens: number; pairKeys: Set<string>; modelIds: Set<string> }>()
  const versionCandidatesByFamily = new Map<string, { key: string; version: readonly number[]; firstIndex: number }[]>()
  for (const bucket of dto.buckets) {
    if (bucket.requests <= 0) continue
    const version = usageDistributionVersionParts(bucket.model)
    if (version.length === 0) continue
    const family = usageDistributionFamilyKey(bucket.model)
    if (family === undefined) continue
    const key = usageDistributionKey('model', bucket.provider, bucket.model)
    const candidates = versionCandidatesByFamily.get(family) ?? []
    const sameVersion = candidates.find(candidate => candidate.key === key)
    if (sameVersion === undefined) candidates.push({ key, version, firstIndex: bucket.index })
    else if (bucket.index < sameVersion.firstIndex) sameVersion.firstIndex = bucket.index
    versionCandidatesByFamily.set(family, candidates)
  }
  for (const bucket of dto.buckets) {
    if (selectedKeys !== null && !selectedKeys.has(usageModelKey(bucket.provider, bucket.model))) continue
    let key = usageDistributionKey(mode, bucket.provider, bucket.model)
    if (mode === 'model' && usageDistributionVersionParts(bucket.model).length === 0) {
      // 无版本模型 ID 当时指向当时已出现的最新版本，不能按现在的最新版本回算历史用量
      const candidates = versionCandidatesByFamily.get(usageDistributionFamilyKey(bucket.model) ?? '') ?? []
      let latestVersionCandidate: { key: string; version: readonly number[]; firstIndex: number } | undefined
      const earliestCandidateIndex = Math.min(...candidates.map(candidate => candidate.firstIndex))
      for (const candidate of candidates) {
        const firstUsableIndex = candidates.length === 1 || candidate.firstIndex === earliestCandidateIndex ? 0 : candidate.firstIndex + 1
        if (firstUsableIndex > bucket.index) continue
        if (latestVersionCandidate === undefined || compareUsageDistributionVersions(candidate.version, latestVersionCandidate.version) > 0) {
          latestVersionCandidate = candidate
        }
      }
      if (latestVersionCandidate !== undefined) key = latestVersionCandidate.key
    }
    let group = groupMap.get(key)
    if (group === undefined) {
      group = { requests: 0, tokens: 0, pairKeys: new Set(), modelIds: new Set() }
      groupMap.set(key, group)
    }
    group.requests += bucket.requests
    group.tokens += bucket.hit + bucket.input + bucket.output
    group.pairKeys.add(usageModelKey(bucket.provider, bucket.model))
    group.modelIds.add(bucket.model)
  }
  return [...groupMap.entries()]
    .map(([key, group]) => ({
      key,
      requests: group.requests,
      tokens: group.tokens,
      pairKeys: [...group.pairKeys],
      modelIds: [...group.modelIds],
    }))
    .sort((left, right) => right.tokens - left.tokens || right.requests - left.requests || left.key.localeCompare(right.key))
}

export function buildUsageDistributionSlices(
  items: readonly UsageDistributionItem[],
  metric: UsageDistributionMetric,
  limit = 4,
): readonly UsageDistributionSlice[] {
  const valueOf = (item: UsageDistributionItem): number => metric === 'tokens' ? item.tokens : item.requests
  const sorted = [...items].sort((left, right) => valueOf(right) - valueOf(left) || right.tokens - left.tokens || right.requests - left.requests || left.key.localeCompare(right.key))
  if (sorted.length === 0) return []
  const total = sorted.reduce((sum, item) => sum + valueOf(item), 0)
  const toSlice = (item: UsageDistributionItem, isOther: boolean): UsageDistributionSlice => {
    const value = valueOf(item)
    return { ...item, value, share: total === 0 ? 0 : value / total, isOther }
  }
  const top = sorted.slice(0, Math.max(1, limit)).map(item => toSlice(item, false))
  const remaining = sorted.slice(Math.max(1, limit))
  if (remaining.length === 0) return top
  const other: UsageDistributionItem = {
    key: '__other__',
    requests: remaining.reduce((sum, item) => sum + item.requests, 0),
    tokens: remaining.reduce((sum, item) => sum + item.tokens, 0),
    pairKeys: [...new Set(remaining.flatMap(item => item.pairKeys))],
    modelIds: [...new Set(remaining.flatMap(item => item.modelIds))],
  }
  return [...top, toSlice(other, true)]
}

export function collectUsageModelGroups(dto: UsageStatsDto): readonly UsageModelGroup[] {
  const groupMap = new Map<string, Map<string, UsageModelOption>>()
  for (const bucket of dto.buckets) {
    const key = usageModelKey(bucket.provider, bucket.model)
    let optionMap = groupMap.get(bucket.provider)
    if (optionMap === undefined) {
      optionMap = new Map()
      groupMap.set(bucket.provider, optionMap)
    }
    if (!optionMap.has(key)) optionMap.set(key, { key, provider: bucket.provider, model: bucket.model })
  }
  const groupList: UsageModelGroup[] = []
  for (const [provider, optionMap] of groupMap) groupList.push({ provider, models: [...optionMap.values()] })
  return groupList
}

export function filterUsageModelGroups(groups: readonly UsageModelGroup[], query: string): readonly UsageModelGroup[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(term => term !== '')
  if (terms.length === 0) return groups
  const matchingGroupList: UsageModelGroup[] = []
  for (const group of groups) {
    const providerText = `${group.provider} ${group.name ?? ''}`.toLocaleLowerCase()
    const matchingModels = group.models.filter((option) => {
      const text = `${providerText} ${option.model.toLocaleLowerCase()} ${option.name?.toLocaleLowerCase() ?? ''}`
      return terms.every(term => text.includes(term))
    })
    if (matchingModels.length === 0) continue
    matchingGroupList.push({ provider: group.provider, models: matchingModels })
  }
  return matchingGroupList
}

export function effectiveUsageModelSelection(
  allKeys: ReadonlySet<string>,
  selectedKeys: ReadonlySet<string> | null,
): ReadonlySet<string> | null {
  if (selectedKeys === null) return null
  const currentList = [...selectedKeys].filter(key => allKeys.has(key))
  return currentList.length === 0 ? null : new Set(currentList)
}

export function toggleUsageModelSelection(
  allKeys: ReadonlySet<string>,
  selectedKeys: ReadonlySet<string> | null,
  key: string,
): ReadonlySet<string> | null {
  if (!allKeys.has(key)) return selectedKeys
  const nextSet = new Set(selectedKeys === null ? allKeys : [...selectedKeys].filter(item => allKeys.has(item)))
  if (nextSet.has(key)) {
    if (nextSet.size <= 1) return selectedKeys
    nextSet.delete(key)
  } else {
    nextSet.add(key)
  }
  return nextSet.size === allKeys.size ? null : nextSet
}

function niceAxisMax(value: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(value))
  const normalized = value / magnitude
  if (normalized <= 1) return magnitude
  if (normalized <= 2) return 2 * magnitude
  if (normalized <= 5) return 5 * magnitude
  return 10 * magnitude
}

export function buildUsageView(dto: UsageStatsDto, selectedKeys: ReadonlySet<string> | null = null): UsageView {
  const pointList: UsagePoint[] = dto.labels.map((label, index) => ({
    index, label, requests: 0, durationMs: 0, reported: 0, input: 0, hit: 0, output: 0, total: 0,
  }))
  let requests = 0
  let durationMs = 0
  let reported = 0
  let input = 0
  let hit = 0
  let output = 0
  for (const bucket of dto.buckets) {
    if (bucket.index < 0 || bucket.index >= pointList.length) continue
    if (selectedKeys !== null && !selectedKeys.has(usageModelKey(bucket.provider, bucket.model))) continue
    const point = pointList[bucket.index]
    if (point === undefined) continue
    const total = bucket.hit + bucket.input + bucket.output
    point.requests += bucket.requests
    point.durationMs += bucket.durationMs
    point.reported += bucket.reported
    point.input += bucket.input
    point.hit += bucket.hit
    point.output += bucket.output
    point.total += total
    requests += bucket.requests
    durationMs += bucket.durationMs
    reported += bucket.reported
    input += bucket.input
    hit += bucket.hit
    output += bucket.output
  }
  const total = hit + input + output
  let maxTotal = 0
  for (const point of pointList) maxTotal = Math.max(maxTotal, point.total)
  return {
    points: pointList,
    summary: {
      requests, durationMs, reported, input, hit, output, total,
      cacheRate: hit + input > 0 ? hit / (hit + input) : null,
      averageDurationMs: requests > 0 ? durationMs / requests : null,
    },
    maxTotal,
    axisMax: maxTotal > 0 ? niceAxisMax(maxTotal) : 0,
  }
}

function trimDecimal(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function compactUnit(value: number): { readonly scale: number; readonly unit: string } {
  if (value >= 1_000_000_000) return { scale: 1_000_000_000, unit: 'B' }
  if (value >= 1_000_000) return { scale: 1_000_000, unit: 'M' }
  if (value >= 1_000) return { scale: 1_000, unit: 'K' }
  return { scale: 1, unit: '' }
}

export function formatTokenMetric(total: number): TokenMetric {
  const { scale, unit } = compactUnit(total)
  if (scale === 1) return { value: Math.round(total).toLocaleString('en-US'), unit }
  if (scale === 1_000) return { value: Math.round(total / scale).toLocaleString('en-US'), unit }
  return { value: (total / scale).toFixed(2), unit }
}

export function formatAxisTick(value: number, axisMax: number): string {
  if (value === 0) return '0'
  const { scale, unit } = compactUnit(axisMax)
  return `${trimDecimal(value / scale)}${unit}`
}

export function formatShortDateLabel(label: string, range: UsageRange): string {
  if (range === '24h') return label
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label)
  if (match === null) return label
  return `${Number(match[2])}/${Number(match[3])}`
}

export function usageTickIndexes(range: UsageRange, count: number): readonly number[] {
  const preferred = range === '24h' ? [0, 4, 8, 12, 16, 20] : range === '7d' ? [0, 3, 6] : [0, 10, 19, 29]
  return preferred.filter(index => index < count)
}

export interface UsageDisplay {
  readonly data: UsageStatsDto | null
  readonly range: UsageRange
}

// 新区间返回前继续展示已加载区间，切换时只替换图表内容而不卸载页面
export function resolveUsageDisplay(
  data: UsageStatsDto | null,
  dataRange: UsageRange | null,
  selectedRange: UsageRange,
): UsageDisplay {
  return { data, range: dataRange ?? selectedRange }
}
