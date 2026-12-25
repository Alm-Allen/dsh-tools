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

export interface MemoryProposalListDto { readonly proposals: readonly MemoryProposalDto[] }
export interface MemoryProposalDecisionDto { readonly id: string; readonly action: MemoryProposalAction; readonly outcome: MemoryProposalOutcome }

export const MEMORY_SENTENCE_GUIDELINE = '仅用简单的一句话描述，最好用祈使句。例如：“XXX会导致性能问题”、“当XXX，要注意XXX”、“用户配置好了XXX环境变量”、“用户偏向于XXX”、“用户更喜欢XXX”、“XXX貌似有XXX的问题”、“未来XXX要XXX”。'
export const MEMORY_PROPOSAL_PENDING_MESSAGE = '已提交记忆提案。提交不等于已保存：用户可能确认、编辑或拒绝。你无需等待、追问或确认结果，也不要默认记忆已保存；继续工作即可。'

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
