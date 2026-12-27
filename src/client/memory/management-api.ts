import {
  MEMORY_MANAGEMENT_PATH,
  type MemoryManagementListDto, type MemoryManagementMutation, type MemoryManagementMutationDto,
  type MemoryManagementProjectsDto, type MemoryManagementQueryDto, type MemoryProjectSummaryDto,
} from '../../shared/memory-contracts.ts'
import {
  MEMORY_TRANSFER_PATH,
  type MemoryTransferDuplicateResultDto, type MemoryTransferExportRequestDto, type MemoryTransferExportResultDto,
  type MemoryTransferImportRequestDto, type MemoryTransferImportResultDto, type MemoryTransferPreviewDto,
  type MemoryTransferRebindResultDto,
} from '../../shared/memory-transfer.ts'

interface ApiEnvelope<T> { readonly ok?: boolean; readonly value?: T; readonly error?: unknown }

function errorMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

async function parseEnvelope<T>(response: Response): Promise<T> {
  const envelope = await response.json().catch(() => null) as ApiEnvelope<T> | null
  if (!response.ok || envelope?.ok !== true || envelope.value === undefined) throw new Error(errorMessage(envelope?.error ?? `HTTP ${response.status}`))
  return envelope.value
}

export function buildMemoryManagementUrl(query: MemoryManagementQueryDto): string {
  const search = new URLSearchParams({ project: query.projectKey })
  if (query.query !== undefined && query.query !== '') search.set('query', query.query)
  if (query.mode !== undefined && query.mode !== 'list') search.set('mode', query.mode)
  if (query.kinds !== undefined) {
    for (const kind of query.kinds) search.append('kind', kind)
  } else if (query.kind !== undefined) search.set('kind', query.kind)
  if (query.tag !== undefined && query.tag !== '') search.set('tag', query.tag)
  if (query.limit !== undefined) search.set('limit', String(query.limit))
  if (query.offset !== undefined && query.offset > 0) search.set('offset', String(query.offset))
  return `${MEMORY_MANAGEMENT_PATH}?${search.toString()}`
}

export async function loadMemoryProjects(signal?: AbortSignal): Promise<readonly MemoryProjectSummaryDto[]> {
  const value = await parseEnvelope<MemoryManagementProjectsDto>(await fetch(MEMORY_MANAGEMENT_PATH, { credentials: 'same-origin', signal }))
  return value.projects
}

export async function loadMemoryManagement(query: MemoryManagementQueryDto, signal?: AbortSignal): Promise<MemoryManagementListDto> {
  return parseEnvelope<MemoryManagementListDto>(await fetch(buildMemoryManagementUrl(query), { credentials: 'same-origin', signal }))
}

export async function mutateMemory(projectKey: string, mutation: MemoryManagementMutation): Promise<MemoryManagementMutationDto> {
  return parseEnvelope<MemoryManagementMutationDto>(await fetch(MEMORY_MANAGEMENT_PATH, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectKey, ...mutation }),
  }))
}

async function postMemoryTransfer<T>(body: object): Promise<T> {
  return parseEnvelope<T>(await fetch(MEMORY_TRANSFER_PATH, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

export function exportMemoryTransfer(input: Omit<MemoryTransferExportRequestDto, 'action'>): Promise<MemoryTransferExportResultDto> {
  return postMemoryTransfer<MemoryTransferExportResultDto>({ action: 'export', ...input })
}

export function previewMemoryTransfer(envelope: string, password: string): Promise<MemoryTransferPreviewDto> {
  return postMemoryTransfer<MemoryTransferPreviewDto>({ action: 'preview', envelope, password })
}

export function importMemoryTransfer(request: MemoryTransferImportRequestDto): Promise<MemoryTransferImportResultDto> {
  return postMemoryTransfer<MemoryTransferImportResultDto>(request)
}

export function rebindMemoryProject(projectId: string, rootPath: string): Promise<MemoryTransferRebindResultDto> {
  return postMemoryTransfer<MemoryTransferRebindResultDto>({ action: 'rebind', projectId, rootPath })
}

export function duplicateMemoryProject(sourceProjectKey: string, targetRootPath: string): Promise<MemoryTransferDuplicateResultDto> {
  return postMemoryTransfer<MemoryTransferDuplicateResultDto>({ action: 'duplicate', sourceProjectKey, targetRootPath })
}
