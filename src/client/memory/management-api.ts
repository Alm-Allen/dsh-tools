import {
  MEMORY_MANAGEMENT_PATH,
  type MemoryManagementListDto, type MemoryManagementMutation, type MemoryManagementMutationDto,
  type MemoryManagementProjectsDto, type MemoryManagementQueryDto, type MemoryProjectSummaryDto,
} from '../../shared/memory-contracts.ts'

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
  if (query.kind !== undefined) search.set('kind', query.kind)
  if (query.tag !== undefined && query.tag !== '') search.set('tag', query.tag)
  if (query.limit !== undefined) search.set('limit', String(query.limit))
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