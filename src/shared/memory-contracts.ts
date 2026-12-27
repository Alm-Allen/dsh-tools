import { ROUTE_PREFIX } from '../compat.ts'

export const MEMORY_STATUSES = ['active', 'needs_review', 'conflicted', 'superseded'] as const
export type MemoryStatus = typeof MEMORY_STATUSES[number]

export const WORK_HISTORY_TOOL_NAME = 'work_history_write'
export const WORK_HISTORY_TAG = 'work-history'
export const WORK_HISTORY_KIND = 'work-history'
export const WORK_HISTORY_SAVED_MESSAGE = '已保存这条工作历史。'
export const WORK_HISTORY_WRITING_GUIDELINE = '工作历史只写本轮实际修改的项目内容，固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长。重点写清本轮修改的内容：涉及哪些文件或功能，具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意。不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值。可以多写几点，但语气要冷淡、平实，不要口语化，不要写流水账、原始日志或逐命令记录。'
export const WORK_HISTORY_TURN_GUIDELINE = '只在确有项目内容改动时记录工作历史：实际新增或修改了项目内容（如代码、配置、文档）时，才调用 work_history_write 保存一条工作历史；只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次，不要记录。'

export const MEMORY_MANAGEMENT_PATH = `${ROUTE_PREFIX}/memory/management`
export const MEMORY_MODEL_FIELD = 'memoryModelRoute'
export const MEMORY_RESEARCH_MODEL_FIELD = 'memoryResearchModelRoute'
export const MEMORY_MAINTENANCE_MODEL_FIELD = 'memoryMaintenanceModelRoute'

export type MemoryKindDto = 'fact' | 'decision' | 'preference' | 'reference' | 'note' | 'work-history'
export const MEMORY_KIND_VALUES: readonly MemoryKindDto[] = ['fact', 'decision', 'preference', 'reference', 'note', 'work-history']
export const MEMORY_KIND_LABELS: Record<MemoryKindDto, string> = {
  fact: '事实', decision: '决定', preference: '偏好', reference: '参考', note: '笔记', 'work-history': '工作历史',
}

export interface MemoryRecordDto {
  readonly id: string
  readonly kind: MemoryKindDto
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tags: readonly string[]
  readonly status: MemoryStatus
  readonly revision: number
  readonly reason: string
  readonly sourceSessionId?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export function isWorkHistoryRecord(record: Pick<MemoryRecordDto, 'kind' | 'tags'>): boolean {
  return record.kind === WORK_HISTORY_KIND || record.tags.includes(WORK_HISTORY_TAG)
}

export interface MemoryProjectSummaryDto {
  readonly projectKey: string
  readonly projectId?: string | null
  readonly rootPath: string | null
  readonly count: number
  readonly updatedAt: number | null
}

export interface MemoryManagementProjectsDto { readonly projects: readonly MemoryProjectSummaryDto[] }

export type MemorySearchMode = 'list' | 'fulltext' | 'vector'
export const MEMORY_MANAGEMENT_PAGE_SIZE = 10

export interface MemoryManagementQueryDto {
  readonly projectKey: string
  readonly query?: string
  readonly mode?: MemorySearchMode
  readonly kind?: MemoryKindDto
  readonly kinds?: readonly MemoryKindDto[]
  readonly tag?: string
  readonly limit?: number
  readonly offset?: number
}

export interface MemoryManagementListDto {
  readonly projectKey: string
  readonly rootPath: string | null
  readonly mode: MemorySearchMode
  readonly records: readonly MemoryRecordDto[]
  readonly total: number
}

export type MemoryManagementMutation =
  | { readonly action: 'update'; readonly id: string; readonly revision: number; readonly kind?: MemoryKindDto; readonly title?: string; readonly summary?: string; readonly content?: string; readonly tags?: readonly string[] }
  | { readonly action: 'delete'; readonly id: string; readonly revision: number }
  | { readonly action: 'clear' }
  | { readonly action: 'reindex' }

export interface MemoryManagementMutationDto {
  readonly action: MemoryManagementMutation['action']
  readonly record?: MemoryRecordDto
  readonly deleted?: boolean
  readonly cleared?: number
  readonly reindexed?: number
}
