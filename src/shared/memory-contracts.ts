import { ROUTE_PREFIX } from '../compat.ts'

export const MEMORY_PROPOSAL_PATH = `${ROUTE_PREFIX}/memory/proposal`
export const MEMORY_PROPOSAL_QUESTION = '要记录这条记忆吗？'
export const MEMORY_PROPOSAL_DETAIL = '可以直接修改这句话，确认后保存。'
export const MEMORY_PROPOSAL_ACCEPT_LABEL = '确认'
export const MEMORY_PROPOSAL_SKIP_LABEL = '拒绝'
export const MEMORY_PROPOSAL_ACCEPT_DESCRIPTION = '确认并保存这条记忆。'
export const MEMORY_PROPOSAL_SKIP_DESCRIPTION = '不保存这条记忆。'
export const MEMORY_PROPOSAL_OPTIONS = [
  { value: 'accept', label: MEMORY_PROPOSAL_ACCEPT_LABEL, description: MEMORY_PROPOSAL_ACCEPT_DESCRIPTION },
  { value: 'skip', label: MEMORY_PROPOSAL_SKIP_LABEL, description: MEMORY_PROPOSAL_SKIP_DESCRIPTION },
] as const
export type MemoryProposalAction = 'accept' | 'skip' | 'dismiss'
export type MemoryProposalOutcome = 'accepted' | 'rejected' | 'edited' | 'dismissed'

export interface MemoryProposalDto {
  readonly id: string
  readonly sessionId: string
  readonly sentence: string
  readonly kind: MemoryKindDto
  readonly tags: readonly string[]
  readonly createdAt: number
  readonly question: string
  readonly options: typeof MEMORY_PROPOSAL_OPTIONS
}

export interface MemoryProposalListDto {
  readonly proposals: readonly MemoryProposalDto[]
}
export interface MemoryProposalDecisionDto { readonly id: string; readonly action: MemoryProposalAction; readonly outcome: MemoryProposalOutcome }

export const MEMORY_SENTENCE_GUIDELINE = "Write one self-contained sentence that makes sense without this conversation, stating what or whom it applies to and any conditions. Use a declarative sentence normally, or an imperative when reminding of a follow-up action. Turn the user's colloquial wording or vague wish into a concrete, checkable statement; do not copy it verbatim or widen the request. For example: \"This project uses pnpm for dependency management.\" \"The user prefers concise replies.\" \"Run pnpm test before changing the API.\" Do not write \"Please remember...\" or similar."
export const MEMORY_PROPOSAL_PENDING_MESSAGE = '已提交记忆提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认记忆已保存；继续工作即可。'
export const WORK_HISTORY_TOOL_NAME = 'work_history_write'
export const WORK_HISTORY_TAG = 'work-history'
export const WORK_HISTORY_SAVED_MESSAGE = '已保存这条工作历史。'
export const WORK_HISTORY_WRITING_GUIDELINE = '工作历史只写本轮实际修改的项目内容，固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长。重点写清本轮修改的内容：涉及哪些文件或功能，具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意。不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值。可以多写几点，但语气要冷淡、平实，不要口语化，不要写流水账、原始日志或逐命令记录。'
export const WORK_HISTORY_TURN_GUIDELINE = '只在确有项目内容改动时记录工作历史：实际新增或修改了项目内容（如代码、配置、文档）时，才调用 work_history_write 保存一条工作历史；只是审查、阅读、讨论、运行检查或提交已有改动等没有改变项目内容的轮次，不要记录。'

export const MEMORY_MANAGEMENT_PATH = `${ROUTE_PREFIX}/memory/management`

export type MemoryKindDto = 'fact' | 'decision' | 'preference' | 'reference' | 'note'
export const MEMORY_KIND_VALUES: readonly MemoryKindDto[] = ['fact', 'decision', 'preference', 'reference', 'note']
export const MEMORY_KIND_LABELS: Record<MemoryKindDto, string> = {
  fact: '事实', decision: '决定', preference: '偏好', reference: '参考', note: '笔记',
}

export interface MemoryRecordDto {
  readonly id: string
  readonly kind: MemoryKindDto
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tags: readonly string[]
  readonly sourceSessionId?: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface MemoryProjectSummaryDto {
  readonly projectKey: string
  readonly rootPath: string | null
  readonly count: number
  readonly updatedAt: number | null
}

export interface MemoryManagementProjectsDto { readonly projects: readonly MemoryProjectSummaryDto[] }

export type MemorySearchMode = 'list' | 'fulltext' | 'vector'

export interface MemoryManagementQueryDto {
  readonly projectKey: string
  readonly query?: string
  readonly mode?: MemorySearchMode
  readonly kind?: MemoryKindDto
  readonly tag?: string
  readonly limit?: number
}

export interface MemoryManagementListDto {
  readonly projectKey: string
  readonly rootPath: string | null
  readonly mode: MemorySearchMode
  readonly records: readonly MemoryRecordDto[]
  readonly total: number
}

export type MemoryManagementMutation =
  | { readonly action: 'update'; readonly id: string; readonly kind?: MemoryKindDto; readonly title?: string; readonly summary?: string; readonly content?: string; readonly tags?: readonly string[] }
  | { readonly action: 'delete'; readonly id: string }
  | { readonly action: 'clear' }
  | { readonly action: 'reindex' }

export interface MemoryManagementMutationDto {
  readonly action: MemoryManagementMutation['action']
  readonly record?: MemoryRecordDto
  readonly deleted?: boolean
  readonly cleared?: number
  readonly reindexed?: number
}
