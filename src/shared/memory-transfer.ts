import { ROUTE_PREFIX } from '../compat.ts'
import type { MemoryKindDto, MemoryStatus } from './memory-contracts.ts'

export const MEMORY_TRANSFER_PATH = `${ROUTE_PREFIX}/memory/backup`
export const MEMORY_TRANSFER_FORMAT = 'dsh-tools-memory-transfer'
export const MEMORY_TRANSFER_VERSION = 1
export const MEMORY_TRANSFER_FILE_SUFFIX = '.dshmem'
export const MEMORY_TRANSFER_MIN_PASSWORD_LENGTH = 8
export const MEMORY_TRANSFER_MAX_PASSWORD_LENGTH = 1024
export const MEMORY_TRANSFER_MAX_ENVELOPE_CHARS = 32 * 1024 * 1024
export const MEMORY_TRANSFER_MAX_REQUEST_BYTES = 64 * 1024 * 1024
export const MEMORY_TRANSFER_MAX_PROJECTS = 500
export const MEMORY_TRANSFER_MAX_RECORDS = 100000
export const MEMORY_TRANSFER_MAX_REVISIONS = 500000

export interface MemoryTransferRecordSnapshotDto {
  readonly id: string
  readonly kind: MemoryKindDto
  readonly title: string
  readonly summary: string
  readonly content: string
  readonly tags: readonly string[]
  readonly sourceSessionId?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly status: MemoryStatus
  readonly reason: string
  readonly revision: number
  readonly deletedAt?: number
}

export interface MemoryTransferRecordDto extends MemoryTransferRecordSnapshotDto {
  // 包含该记录此前每个修订的完整快照；按 revision 升序
  readonly revisions: readonly MemoryTransferRecordSnapshotDto[]
}

export interface MemoryTransferProjectDto {
  readonly projectName?: string
  // 项目在 .dsh/memory-id 中保存的 UUID；不回传或恢复源机器目录路径
  readonly projectId: string
  readonly records: readonly MemoryTransferRecordDto[]
}

export interface MemoryTransferPayloadDto {
  readonly version: typeof MEMORY_TRANSFER_VERSION
  readonly exportedAt: number
  readonly includeWorkHistory: boolean
  readonly projects: readonly MemoryTransferProjectDto[]
}

export interface MemoryTransferExportRequestDto {
  readonly action: 'export'
  readonly projectKeys: readonly string[]
  readonly includeWorkHistory: boolean
  readonly password: string
}

export interface MemoryTransferExportResultDto {
  readonly fileName: string
  readonly envelope: string
  readonly projectCount: number
  readonly recordCount: number
  readonly revisionCount: number
}

export interface MemoryTransferExistingProjectDto {
  readonly projectKey: string
  readonly rootPath: string | null
  readonly count: number
}

export interface MemoryTransferPreviewRecordSampleDto {
  readonly id: string
  readonly title: string
  readonly kind: MemoryKindDto
  readonly revision: number
}

export interface MemoryTransferPreviewProjectDto {
  readonly projectName?: string
  readonly sourceProjectId: string
  readonly recordCount: number
  readonly knowledgeCount: number
  readonly workHistoryCount: number
  readonly revisionCount: number
  readonly statusCounts: Readonly<Record<MemoryStatus, number>>
  readonly existingProject: MemoryTransferExistingProjectDto | null
  readonly newCount: number
  readonly duplicateCount: number
  readonly conflictCount: number
  readonly conflictSamples: readonly MemoryTransferPreviewRecordSampleDto[]
  readonly duplicateSamples: readonly MemoryTransferPreviewRecordSampleDto[]
}

export interface MemoryTransferPreviewDto {
  readonly exportedAt: number
  readonly includeWorkHistory: boolean
  readonly projectCount: number
  readonly recordCount: number
  readonly revisionCount: number
  readonly projects: readonly MemoryTransferPreviewProjectDto[]
}

export type MemoryTransferImportTargetMode = 'existing' | 'bind' | 'new'

export interface MemoryTransferImportTargetDto {
  readonly sourceProjectId: string
  readonly mode: MemoryTransferImportTargetMode
  // existing 时必填，须是 sourceProjectId 当前的本地项目
  readonly projectKey?: string
  // bind 或 new 时必填，由用户在本机显式选择，不能取自备份
  readonly rootPath?: string
}

export interface MemoryTransferImportRequestDto {
  readonly action: 'import'
  readonly envelope: string
  readonly password: string
  readonly confirmed: true
  readonly targets: readonly MemoryTransferImportTargetDto[]
}

export type MemoryTransferImportStatus = 'imported' | 'partial' | 'unchanged' | 'conflict' | 'failed'

export interface MemoryTransferImportProjectResultDto {
  readonly sourceProjectId: string
  readonly targetProjectId: string | null
  readonly targetProjectKey: string | null
  readonly status: MemoryTransferImportStatus
  readonly added: number
  readonly skippedDuplicates: number
  readonly conflicts: number
  readonly error?: string
}

export interface MemoryTransferImportResultDto {
  readonly results: readonly MemoryTransferImportProjectResultDto[]
  readonly added: number
  readonly skippedDuplicates: number
  readonly conflicts: number
}

export interface MemoryTransferRebindRequestDto {
  readonly action: 'rebind'
  readonly projectId: string
  readonly rootPath: string
}

export interface MemoryTransferRebindResultDto {
  readonly projectId: string
  readonly projectKey: string
}

export interface MemoryTransferDuplicateRequestDto {
  readonly action: 'duplicate'
  readonly sourceProjectKey: string
  readonly targetRootPath: string
}

export interface MemoryTransferDuplicateResultDto {
  readonly projectId: string
  readonly projectKey: string
  readonly recordCount: number
  readonly revisionCount: number
}

export type MemoryTransferAction = 'export' | 'preview' | 'import' | 'rebind' | 'duplicate'
