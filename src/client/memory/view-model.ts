import { MEMORY_KIND_VALUES, MEMORY_MANAGEMENT_PAGE_SIZE, WORK_HISTORY_KIND, type MemoryKindDto, type MemoryRecordDto } from '../../shared/memory-contracts.ts'

export const MEMORY_KIND_ORDER: readonly MemoryKindDto[] = MEMORY_KIND_VALUES
export const DEFAULT_MEMORY_KIND_FILTER: readonly MemoryKindDto[] = MEMORY_KIND_VALUES.filter(kind => kind !== WORK_HISTORY_KIND)

export function toggleMemoryKindFilter(selected: readonly MemoryKindDto[], kind: MemoryKindDto): readonly MemoryKindDto[] {
  if (!selected.includes(kind)) return [...selected, kind]
  if (selected.length <= 1) return selected
  return selected.filter(item => item !== kind)
}

export interface MemoryRecordGroup {
  readonly kind: MemoryKindDto
  readonly records: readonly MemoryRecordDto[]
}

export function groupMemoryRecordsByKind(records: readonly MemoryRecordDto[]): MemoryRecordGroup[] {
  const grouped = new Map<MemoryKindDto, MemoryRecordDto[]>()
  for (const record of records) {
    const bucket = grouped.get(record.kind) ?? []
    bucket.push(record)
    grouped.set(record.kind, bucket)
  }
  const groups: MemoryRecordGroup[] = []
  for (const kind of MEMORY_KIND_ORDER) {
    const bucket = grouped.get(kind)
    if (bucket !== undefined && bucket.length > 0) groups.push({ kind, records: bucket })
  }
  return groups
}

export function splitMemoryTags(value: string): string[] {
  return [...new Set(value.split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean))]
}

export function memoryPageCount(total: number): number {
  return Math.max(1, Math.ceil(Math.max(0, total) / MEMORY_MANAGEMENT_PAGE_SIZE))
}

export function memoryPageOffset(page: number): number {
  return (Math.max(1, Math.trunc(page)) - 1) * MEMORY_MANAGEMENT_PAGE_SIZE
}

export function hasMemorySearchQuery(searchText: string, query: string): boolean {
  return searchText.trim() !== '' || query !== ''
}

export function getMemoryRecordSummary(record: Pick<MemoryRecordDto, 'summary' | 'content'>, expanded: boolean): string {
  if (expanded) return ''
  const summary = record.summary.trim()
  if (summary === '') return ''
  const normalizedSummary = summary.replace(/\s+/g, ' ')
  const normalizedContent = record.content.replace(/\s+/g, ' ').trim()
  return normalizedContent.startsWith(normalizedSummary) ? '' : record.summary
}
