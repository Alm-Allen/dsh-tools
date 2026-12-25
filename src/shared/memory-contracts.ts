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

export interface WorkHistoryProposalDto {
  readonly id: string
  readonly sessionId: string
  readonly content: string
  readonly createdAt: number
  readonly question: string
  readonly options: typeof MEMORY_PROPOSAL_OPTIONS
}

export interface MemoryProposalListDto {
  readonly proposals: readonly MemoryProposalDto[]
  readonly workHistoryProposals: readonly WorkHistoryProposalDto[]
}
export interface MemoryProposalDecisionDto { readonly id: string; readonly action: MemoryProposalAction; readonly outcome: MemoryProposalOutcome }

export const MEMORY_SENTENCE_GUIDELINE = '用一句话写清一条脱离当前对话也能独立看懂的信息，通常用陈述句；需要提醒后续操作时可以用祈使句。例如：“这个项目使用 pnpm 管理依赖。”“用户偏向于简洁的回复。”“修改 API 前先运行 pnpm test。”不要写“请记住……”之类的话。'
export const MEMORY_PROPOSAL_PENDING_MESSAGE = '已提交记忆提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认记忆已保存；继续工作即可。'
export const WORK_HISTORY_TOOL_NAME = 'work_history_write'
export const WORK_HISTORY_TAG = 'work-history'
export const WORK_HISTORY_PROPOSAL_QUESTION = '要记录这条工作历史吗？'
export const WORK_HISTORY_PROPOSAL_DETAIL = '可以直接修改这段工作历史，确认后保存。'
export const WORK_HISTORY_PROPOSAL_PENDING_MESSAGE = '已提交工作历史提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认工作历史已保存；继续工作即可。'
export const WORK_HISTORY_WRITING_GUIDELINE = '工作历史固定格式为分点记录：每一点单独一行，以“- ”开头，每一点都是一条陈述句，可以稍长。重点写清本轮修改的内容：涉及哪些文件或功能，具体改了什么、为什么改、修改结果如何；其他工作简要带过，并写清还有什么未完成或下次要注意。不要总在结尾追加每次都会重复的验证结果、测试数量、文档或变更记录更新等例行内容，它们没有记录价值。可以多写几点，但语气要冷淡、平实，不要口语化，不要写流水账、原始日志或逐命令记录。'
export const WORK_HISTORY_TURN_GUIDELINE = '每轮结束前，思考一下是否需要记录工作历史。需要时再调用 work_history_write 提交一条本轮工作历史。只提交一次；提交后不要等待、追问或核查结果，也不要默认它已保存。'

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
