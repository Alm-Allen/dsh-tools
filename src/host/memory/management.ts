import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { isSameOriginMutation } from '../same-origin.ts'
import { readRequestJsonObject, sendJson } from '../route-http.ts'
import {
  MEMORY_KIND_VALUES, MEMORY_MANAGEMENT_PAGE_SIZE, MEMORY_MANAGEMENT_PATH,
  type MemoryKindDto, type MemoryManagementListDto, type MemoryManagementQueryDto,
  type MemoryProjectSummaryDto, type MemoryRecordDto, type MemorySearchMode,
} from '../../shared/memory-contracts.ts'
import { MEMORY_TRANSFER_MAX_REQUEST_BYTES, MEMORY_TRANSFER_PATH } from '../../shared/memory-transfer.ts'
import type { MemoryService } from './service.ts'
import type { MemoryRecord } from './store.ts'
import { handleMemoryTransferAction, MemoryTransferError } from './transfer.ts'

export class MemoryManagementError extends Error {}

export function memoryRecordDto(record: MemoryRecord): MemoryRecordDto {
  return {
    id: record.id, kind: record.kind, title: record.title, summary: record.summary, content: record.content,
    tags: record.tags, ...(record.sourceSessionId === undefined ? {} : { sourceSessionId: record.sourceSessionId }),
    status: record.status, revision: record.revision, reason: record.reason,
    createdAt: record.createdAt, updatedAt: record.updatedAt,
  }
}

function readKind(value: unknown): MemoryKindDto | undefined {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || !(MEMORY_KIND_VALUES as readonly string[]).includes(value)) {
    throw new MemoryManagementError('记忆类型无效。')
  }
  return value as MemoryKindDto
}

function readKinds(searchParams: URLSearchParams): MemoryKindDto[] | undefined {
  const values = searchParams.getAll('kind').flatMap(value => value.split(',')).map(value => value.trim()).filter(Boolean)
  if (values.length === 0) return undefined
  const kinds: MemoryKindDto[] = []
  for (const value of values) {
    if (!(MEMORY_KIND_VALUES as readonly string[]).includes(value)) throw new MemoryManagementError('记忆类型无效。')
    if (!kinds.includes(value as MemoryKindDto)) kinds.push(value as MemoryKindDto)
  }
  return kinds
}

function readLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') return MEMORY_MANAGEMENT_PAGE_SIZE
  const limit = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(limit)) throw new MemoryManagementError('limit 必须是数字。')
  return Math.max(1, Math.min(500, Math.trunc(limit)))
}

function readOffset(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0
  const offset = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(offset) || offset < 0) throw new MemoryManagementError('offset 必须是非负数字。')
  return Math.min(1_000_000, Math.trunc(offset))
}

export function parseMemoryManagementQuery(searchParams: URLSearchParams): MemoryManagementQueryDto {
  const projectKey = (searchParams.get('project') ?? '').trim()
  if (projectKey === '') throw new MemoryManagementError('缺少项目键。')
  const rawMode = searchParams.get('mode') ?? 'list'
  if (rawMode !== 'list' && rawMode !== 'fulltext' && rawMode !== 'vector') throw new MemoryManagementError('检索模式无效。')
  const query = (searchParams.get('query') ?? '').trim()
  if ((rawMode === 'fulltext' || rawMode === 'vector') && query === '') throw new MemoryManagementError('请输入检索词。')
  const kinds = readKinds(searchParams)
  const tag = (searchParams.get('tag') ?? '').trim() || undefined
  return { projectKey, mode: rawMode as MemorySearchMode, ...(query === '' ? {} : { query }), ...(kinds === undefined ? {} : { kinds }), ...(tag === undefined ? {} : { tag }), limit: readLimit(searchParams.get('limit') ?? undefined), offset: readOffset(searchParams.get('offset') ?? undefined) }
}

export function listMemoryProjectSummaries(service: MemoryService): MemoryProjectSummaryDto[] {
  return service.listProjects()
}

export function listManagedMemories(service: MemoryService, query: MemoryManagementQueryDto): MemoryManagementListDto {
  const store = service.getStore(query.projectKey)
  const limit = readLimit(query.limit)
  const offset = readOffset(query.offset)
  const kinds = query.kinds ?? (query.kind === undefined ? undefined : [query.kind])
  const filter = { ...(kinds === undefined ? {} : { kinds }), ...(query.tag === undefined ? {} : { tag: query.tag }) }
  let records: readonly MemoryRecord[]
  let total: number
  if (query.mode === 'fulltext') {
    const matched = store.searchFullText(query.query ?? '', { ...filter, limit: 500 })
    total = matched.length
    records = matched.slice(offset, offset + limit).map(hit => hit.record)
  } else if (query.mode === 'vector') {
    const matched = store.searchVector(query.query ?? '', { ...filter, limit: 500 })
    total = matched.length
    records = matched.slice(offset, offset + limit).map(hit => hit.record)
  } else {
    records = store.list({ ...filter, limit, offset })
    total = store.count(filter)
  }
  const project = service.listProjects().find(item => item.projectKey === query.projectKey)
  return { projectKey: query.projectKey, rootPath: project?.rootPath ?? null, mode: query.mode ?? 'list', records: records.map(memoryRecordDto), total }
}

export function registerMemoryManagementRoute(ctx: Context, service: MemoryService): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== MEMORY_MANAGEMENT_PATH) { sendJson(response, 404, { ok: false, error: 'Not Found' }); return }
    if (request.method === 'GET') {
      try {
        if (!url.searchParams.has('project')) {
          sendJson(response, 200, { ok: true, value: { projects: listMemoryProjectSummaries(service) } })
          return
        }
        sendJson(response, 200, { ok: true, value: listManagedMemories(service, parseMemoryManagementQuery(url.searchParams)) })
      } catch (error) {
        sendJson(response, error instanceof MemoryManagementError ? 400 : 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      return
    }
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'Method Not Allowed' }); return }
    if (!isSameOriginMutation(request)) { sendJson(response, 403, { ok: false, error: 'Cross-origin request rejected.' }); return }
    let body: Record<string, unknown>
    try { body = await readRequestJsonObject(request) } catch { sendJson(response, 400, { ok: false, error: 'Malformed JSON request.' }); return }
    const projectKey = typeof body.projectKey === 'string' ? body.projectKey.trim() : ''
    if (!/^[0-9a-f]{64}$/.test(projectKey)) { sendJson(response, 400, { ok: false, error: '项目键无效。' }); return }
    try {
      const action = body.action
      const revision = body.revision
      if ((action === 'update' || action === 'delete') && (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)) {
        throw new MemoryManagementError('缺少有效的记忆版本，请刷新后重试。')
      }
      if (action === 'update') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id === '') throw new MemoryManagementError('缺少记忆 id。')
        const record = service.getStore(projectKey).update(id, {
          revision: revision as number,
          ...(body.kind === undefined ? {} : { kind: readKind(body.kind)! }),
          ...(typeof body.title === 'string' ? { title: body.title } : {}),
          ...(typeof body.summary === 'string' ? { summary: body.summary } : {}),
          ...(typeof body.content === 'string' ? { content: body.content } : {}),
          ...(Array.isArray(body.tags) && body.tags.every(item => typeof item === 'string') ? { tags: body.tags as string[] } : {}),
        })
        sendJson(response, 200, { ok: true, value: { action: 'update', record: memoryRecordDto(record) } })
        return
      }
      if (action === 'delete') {
        const id = typeof body.id === 'string' ? body.id : ''
        if (id === '') throw new MemoryManagementError('缺少记忆 id。')
        sendJson(response, 200, { ok: true, value: { action: 'delete', deleted: service.getStore(projectKey).delete(id, revision as number) } })
        return
      }
      if (action === 'clear') { sendJson(response, 200, { ok: true, value: { action: 'clear', cleared: service.getStore(projectKey).clear() } }); return }
      if (action === 'reindex') { sendJson(response, 200, { ok: true, value: { action: 'reindex', reindexed: service.getStore(projectKey).reindexEmbeddings() } }); return }
      throw new MemoryManagementError('不支持的管理动作。')
    } catch (error) {
      sendJson(response, error instanceof MemoryManagementError ? 400 : 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  const stopManagement = ctx.webServer.register({ kind: 'exact', path: MEMORY_MANAGEMENT_PATH, handler })
  const stopTransfer = registerMemoryTransferRoute(ctx, service)
  return () => { stopManagement(); stopTransfer() }
}

export function registerMemoryTransferRoute(ctx: Context, service: MemoryService): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== MEMORY_TRANSFER_PATH) { sendJson(response, 404, { ok: false, error: 'Not Found' }); return }
    if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'Method Not Allowed' }); return }
    if (!isSameOriginMutation(request)) { sendJson(response, 403, { ok: false, error: 'Cross-origin request rejected.' }); return }
    let body: Record<string, unknown>
    try { body = await readRequestJsonObject(request, MEMORY_TRANSFER_MAX_REQUEST_BYTES) } catch { sendJson(response, 400, { ok: false, error: 'Malformed JSON request.' }); return }
    try {
      sendJson(response, 200, { ok: true, value: await handleMemoryTransferAction(service, body) })
    } catch (error) {
      sendJson(response, error instanceof MemoryTransferError ? 400 : 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return ctx.webServer.register({ kind: 'exact', path: MEMORY_TRANSFER_PATH, handler })
}
