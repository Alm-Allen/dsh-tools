import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto'
import path from 'node:path'
import { MEMORY_KIND_VALUES, MEMORY_STATUSES, WORK_HISTORY_TAG, type MemoryKindDto, type MemoryStatus } from '../../shared/memory-contracts.ts'
import {
  MEMORY_TRANSFER_FILE_SUFFIX, MEMORY_TRANSFER_FORMAT, MEMORY_TRANSFER_MAX_ENVELOPE_CHARS, MEMORY_TRANSFER_MAX_PASSWORD_LENGTH,
  MEMORY_TRANSFER_MAX_PROJECTS, MEMORY_TRANSFER_MAX_RECORDS, MEMORY_TRANSFER_MAX_REVISIONS,
  MEMORY_TRANSFER_MIN_PASSWORD_LENGTH, MEMORY_TRANSFER_VERSION,
  type MemoryTransferDuplicateRequestDto, type MemoryTransferDuplicateResultDto,
  type MemoryTransferExportRequestDto, type MemoryTransferExportResultDto,
  type MemoryTransferImportProjectResultDto, type MemoryTransferImportRequestDto,
  type MemoryTransferImportResultDto, type MemoryTransferImportTargetDto,
  type MemoryTransferPayloadDto, type MemoryTransferPreviewDto, type MemoryTransferPreviewProjectDto,
  type MemoryTransferRebindRequestDto,
  type MemoryTransferRebindResultDto, type MemoryTransferRecordDto, type MemoryTransferRecordSnapshotDto,
} from '../../shared/memory-transfer.ts'
import type { MemoryService } from './service.ts'
import type { MemoryTransferRecordImportResult, MemoryTransferRecordComparison } from './store.ts'

const SCRYPT_N = 1 << 16
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_MAXMEM = 128 * 1024 * 1024
const KEY_BYTES = 32
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PROJECT_KEY_RE = /^[0-9a-f]{64}$/

export class MemoryTransferError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryTransferError' }
}

function invalid(message: string): MemoryTransferError { return new MemoryTransferError(message) }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }

function assertKnownKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(value)) if (!allowedSet.has(key)) throw invalid(`备份文件内容无效：${label}包含未知字段。`)
}

function readString(value: unknown, label: string, allowEmpty = false, maxLength = 1024 * 1024): string {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) throw invalid(`备份文件内容无效：${label}缺失或格式错误。`)
  if (value.length > maxLength) throw invalid(`备份文件内容无效：${label}过长。`)
  return value
}

function readInteger(value: unknown, label: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw invalid(`备份文件内容无效：${label}格式错误。`)
  return value
}

function readOptionalInteger(value: unknown, label: string, minimum = 0): number | undefined {
  return value === undefined ? undefined : readInteger(value, label, minimum)
}

function readPasswordForExport(value: unknown): string {
  if (typeof value !== 'string' || value.length < MEMORY_TRANSFER_MIN_PASSWORD_LENGTH) throw invalid(`导出密码至少需要 ${MEMORY_TRANSFER_MIN_PASSWORD_LENGTH} 个字符。`)
  if (value.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH) throw invalid('导出密码过长。')
  return value
}

function readPasswordForRead(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw invalid('请输入备份密码。')
  if (value.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH) throw invalid('备份密码过长。')
  return value
}

function readSnapshotFields(value: Record<string, unknown>): MemoryTransferRecordSnapshotDto {
  const id = readString(value.id, '记忆 id', false, 200)
  if (typeof value.kind !== 'string' || !(MEMORY_KIND_VALUES as readonly string[]).includes(value.kind)) throw invalid('备份文件内容无效：记忆类型错误。')
  const title = readString(value.title, '记忆标题')
  const summary = readString(value.summary, '记忆摘要', true)
  const content = readString(value.content, '记忆正文')
  if (!Array.isArray(value.tags) || value.tags.length > 1000 || !value.tags.every(tag => typeof tag === 'string' && tag.length <= 1000)) throw invalid('备份文件内容无效：记忆标签格式错误。')
  const sourceSessionId = value.sourceSessionId === undefined ? undefined : readString(value.sourceSessionId, '来源会话', true, 1000)
  const createdAt = readInteger(value.createdAt, '创建时间')
  const updatedAt = readInteger(value.updatedAt, '更新时间')
  if (typeof value.status !== 'string' || !(MEMORY_STATUSES as readonly string[]).includes(value.status)) throw invalid('备份文件内容无效：记忆状态错误。')
  const reason = readString(value.reason, '记忆依据', true)
  const revision = readInteger(value.revision, '记忆版本', 1)
  const deletedAt = readOptionalInteger(value.deletedAt, '删除时间')
  return {
    id, kind: value.kind as MemoryKindDto, title, summary, content, tags: [...value.tags] as string[],
    ...(sourceSessionId === undefined ? {} : { sourceSessionId }), createdAt, updatedAt, status: value.status as MemoryStatus,
    reason, revision, ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

const SNAPSHOT_KEYS = ['id', 'kind', 'title', 'summary', 'content', 'tags', 'sourceSessionId', 'createdAt', 'updatedAt', 'status', 'reason', 'revision', 'deletedAt'] as const
const RECORD_KEYS = [...SNAPSHOT_KEYS, 'revisions'] as const

function readSnapshot(value: unknown): MemoryTransferRecordSnapshotDto {
  if (!isRecord(value)) throw invalid('备份文件内容无效：记忆记录格式错误。')
  assertKnownKeys(value, SNAPSHOT_KEYS, '记忆记录')
  return readSnapshotFields(value)
}

function readTransferRecord(value: unknown): MemoryTransferRecordDto {
  if (!isRecord(value)) throw invalid('备份文件内容无效：记忆记录格式错误。')
  assertKnownKeys(value, RECORD_KEYS, '记忆记录')
  const snapshot = readSnapshotFields(value)
  if (!Array.isArray(value.revisions)) throw invalid('备份文件内容无效：修订快照格式错误。')
  if (value.revisions.length !== snapshot.revision - 1) throw invalid('备份文件内容无效：修订快照数量与版本不一致。')
  const revisions = value.revisions.map((item, index) => {
    const revision = readSnapshot(item)
    if (revision.id !== snapshot.id || revision.revision !== index + 1) throw invalid('备份文件内容无效：修订快照版本不连续。')
    return revision
  })
  return { ...snapshot, revisions }
}

export function readMemoryTransferPayload(value: unknown): MemoryTransferPayloadDto {
  if (!isRecord(value)) throw invalid('备份文件内容无效：缺少数据对象。')
  assertKnownKeys(value, ['version', 'exportedAt', 'includeWorkHistory', 'projects'], '备份数据')
  if (value.version !== MEMORY_TRANSFER_VERSION) throw invalid('不支持此备份文件版本。')
  const exportedAt = readInteger(value.exportedAt, '导出时间')
  if (typeof value.includeWorkHistory !== 'boolean') throw invalid('备份文件内容无效：工作历史开关错误。')
  if (!Array.isArray(value.projects) || value.projects.length === 0 || value.projects.length > MEMORY_TRANSFER_MAX_PROJECTS) throw invalid('备份文件内容无效：项目数量超出限制。')
  const projectIdSet = new Set<string>()
  let recordCount = 0
  let revisionCount = 0
  const projects = value.projects.map(project => {
    if (!isRecord(project)) throw invalid('备份文件内容无效：项目格式错误。')
    assertKnownKeys(project, ['projectId', 'projectName', 'records'], '项目')
    const recordIdSet = new Set<string>()
    const projectName = project.projectName === undefined ? undefined : readString(project.projectName, '项目名', false, 512)
    if (projectName && /[/\\\x00-\x1f]/.test(projectName)) throw invalid('备份文件中的项目名无效。')
    const projectId = readString(project.projectId, '项目身份', false, 64).toLowerCase()
    if (!UUID_RE.test(projectId)) throw invalid('备份文件内容无效：项目身份无效。')
    if (projectIdSet.has(projectId)) throw invalid('备份文件内容无效：项目身份重复。')
    projectIdSet.add(projectId)
    if (!Array.isArray(project.records)) throw invalid('备份文件内容无效：项目记录格式错误。')
    const records = project.records.map(readTransferRecord)
    for (const record of records) {
      if (recordIdSet.has(record.id)) throw invalid('备份文件内容无效：记忆 id 重复。')
      recordIdSet.add(record.id)
      if (!value.includeWorkHistory && (record.tags.includes(WORK_HISTORY_TAG) || record.revisions.some(item => item.tags.includes(WORK_HISTORY_TAG)))) throw invalid('备份文件内容无效：未包含工作历史。')
      recordCount++
      revisionCount += record.revisions.length
    }
    return { projectId, ...(projectName && { projectName }), records }
  })
  if (recordCount > MEMORY_TRANSFER_MAX_RECORDS || revisionCount > MEMORY_TRANSFER_MAX_REVISIONS) throw invalid('备份文件内容超出限制。')
  return { version: MEMORY_TRANSFER_VERSION, exportedAt, includeWorkHistory: value.includeWorkHistory, projects }
}

function transferAssociatedData(): Buffer {
  return Buffer.from(MEMORY_TRANSFER_FORMAT + String.fromCharCode(0) + String(MEMORY_TRANSFER_VERSION), 'utf8')
}

function deriveTransferKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM }, (error, key) => {
      if (error !== null) reject(error)
      else resolve(key)
    })
  })
}

function isBase64(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)
}

function readBase64(value: unknown, bytes: number): Buffer {
  if (!isBase64(value)) throw invalid('备份文件格式无效。')
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length !== bytes) throw invalid('备份文件格式无效。')
  return decoded
}

export async function sealMemoryTransferPayload(payload: MemoryTransferPayloadDto, password: string): Promise<string> {
  const checkedPassword = readPasswordForExport(password)
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const key = await deriveTransferKey(checkedPassword, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(transferAssociatedData())
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()])
  const envelope = {
    format: MEMORY_TRANSFER_FORMAT,
    version: MEMORY_TRANSFER_VERSION,
    kdf: { name: 'scrypt', salt: salt.toString('base64'), n: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64') },
    data: data.toString('base64'),
  }
  const content = JSON.stringify(envelope, null, 2) + '\n'
  if (content.length > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) throw invalid('加密备份超过 32 MiB，请减少所选项目后重试。')
  return content
}

export async function openMemoryTransferEnvelope(content: string, password: string): Promise<MemoryTransferPayloadDto> {
  if (typeof content !== 'string' || content.length === 0) throw invalid('备份文件为空。')
  if (content.length > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) throw invalid('备份文件过大。')
  const checkedPassword = readPasswordForRead(password)
  let parsed: unknown
  try { parsed = JSON.parse(content) as unknown } catch { throw invalid('备份文件不是有效的 JSON。') }
  if (!isRecord(parsed)) throw invalid('备份文件格式无效。')
  assertKnownKeys(parsed, ['format', 'version', 'kdf', 'cipher', 'data'], '加密信封')
  if (parsed.format !== MEMORY_TRANSFER_FORMAT) throw invalid('这不是 dsh-tools 项目记忆备份文件。')
  if (parsed.version !== MEMORY_TRANSFER_VERSION) throw invalid('不支持此备份文件版本。')
  const kdf = parsed.kdf
  const cipherInfo = parsed.cipher
  if (!isRecord(kdf) || !isRecord(cipherInfo)) throw invalid('备份文件格式无效。')
  assertKnownKeys(kdf, ['name', 'salt', 'n', 'r', 'p'], '密钥派生参数')
  assertKnownKeys(cipherInfo, ['name', 'iv', 'tag'], '加密参数')
  if (kdf.name !== 'scrypt' || kdf.n !== SCRYPT_N || kdf.r !== SCRYPT_R || kdf.p !== SCRYPT_P || cipherInfo.name !== 'aes-256-gcm') throw invalid('备份文件格式无效。')
  const salt = readBase64(kdf.salt, SALT_BYTES)
  const iv = readBase64(cipherInfo.iv, IV_BYTES)
  const tag = readBase64(cipherInfo.tag, TAG_BYTES)
  if (!isBase64(parsed.data)) throw invalid('备份文件格式无效。')
  const data = Buffer.from(parsed.data, 'base64')
  let plaintext: string
  try {
    const key = await deriveTransferKey(checkedPassword, salt)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(transferAssociatedData())
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    throw invalid('密码不正确，或备份文件已损坏。')
  }
  let payload: unknown
  try { payload = JSON.parse(plaintext) as unknown } catch { throw invalid('备份文件内容无效。') }
  return readMemoryTransferPayload(payload)
}

function readProjectKeyList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MEMORY_TRANSFER_MAX_PROJECTS) throw invalid('请选择要导出的项目。')
  const keyList: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !PROJECT_KEY_RE.test(item)) throw invalid('项目键无效。')
    if (keyList.includes(item)) throw invalid('导出的项目不能重复。')
    keyList.push(item)
  }
  return keyList
}

function readExportRequest(value: Record<string, unknown>): MemoryTransferExportRequestDto {
  assertKnownKeys(value, ['action', 'projectKeys', 'includeWorkHistory', 'password'], '导出请求')
  if (typeof value.includeWorkHistory !== 'boolean') throw invalid('includeWorkHistory 必须是布尔值。')
  return { action: 'export', projectKeys: readProjectKeyList(value.projectKeys), includeWorkHistory: value.includeWorkHistory, password: readPasswordForExport(value.password) }
}

function readPreviewRequest(value: Record<string, unknown>): { envelope: string; password: string } {
  assertKnownKeys(value, ['action', 'envelope', 'password'], '预览请求')
  return { envelope: readString(value.envelope, '备份文件内容', false, MEMORY_TRANSFER_MAX_ENVELOPE_CHARS), password: readPasswordForRead(value.password) }
}

function readImportTarget(value: unknown): MemoryTransferImportTargetDto {
  if (!isRecord(value)) throw invalid('导入目标格式错误。')
  assertKnownKeys(value, ['sourceProjectId', 'mode', 'projectKey', 'rootPath'], '导入目标')
  const sourceProjectId = readString(value.sourceProjectId, '来源项目身份', false, 64).toLowerCase()
  if (!UUID_RE.test(sourceProjectId)) throw invalid('来源项目身份无效。')
  if (value.mode !== 'existing' && value.mode !== 'bind' && value.mode !== 'new') throw invalid('导入目标模式无效。')
  if (value.mode === 'existing') {
    if (typeof value.projectKey !== 'string' || !PROJECT_KEY_RE.test(value.projectKey)) throw invalid('existing 模式需要有效的本地项目键。')
    return { sourceProjectId, mode: 'existing', projectKey: value.projectKey }
  }
  if (typeof value.rootPath !== 'string' || value.rootPath.length === 0 || value.rootPath.length > 4096 || !path.isAbsolute(value.rootPath)) throw invalid('请选择本机的绝对目录。')
  return { sourceProjectId, mode: value.mode, rootPath: value.rootPath }
}

function readImportRequest(value: Record<string, unknown>): MemoryTransferImportRequestDto {
  assertKnownKeys(value, ['action', 'envelope', 'password', 'confirmed', 'targets'], '导入请求')
  if (value.confirmed !== true) throw invalid('请先预览并确认后再导入。')
  if (!Array.isArray(value.targets) || value.targets.length === 0 || value.targets.length > MEMORY_TRANSFER_MAX_PROJECTS) throw invalid('缺少导入目标。')
  const targets = value.targets.map(readImportTarget)
  if (new Set(targets.map(target => target.sourceProjectId)).size !== targets.length) throw invalid('导入目标不能重复。')
  return { action: 'import', envelope: readString(value.envelope, '备份文件内容', false, MEMORY_TRANSFER_MAX_ENVELOPE_CHARS), password: readPasswordForRead(value.password), confirmed: true, targets }
}

function readRebindRequest(value: Record<string, unknown>): MemoryTransferRebindRequestDto {
  assertKnownKeys(value, ['action', 'projectId', 'rootPath'], '重新关联请求')
  const projectId = readString(value.projectId, '项目身份', false, 64).toLowerCase()
  if (!UUID_RE.test(projectId)) throw invalid('项目身份无效。')
  if (typeof value.rootPath !== 'string' || value.rootPath.length === 0 || value.rootPath.length > 4096 || !path.isAbsolute(value.rootPath)) throw invalid('请选择本机的绝对目录。')
  return { action: 'rebind', projectId, rootPath: value.rootPath }
}

function readDuplicateRequest(value: Record<string, unknown>): MemoryTransferDuplicateRequestDto {
  assertKnownKeys(value, ['action', 'sourceProjectKey', 'targetRootPath'], '重复副本请求')
  if (typeof value.sourceProjectKey !== 'string' || !PROJECT_KEY_RE.test(value.sourceProjectKey)) throw invalid('源项目键无效。')
  if (typeof value.targetRootPath !== 'string' || value.targetRootPath.length === 0 || value.targetRootPath.length > 4096 || !path.isAbsolute(value.targetRootPath)) throw invalid('请选择本机的绝对目录。')
  return { action: 'duplicate', sourceProjectKey: value.sourceProjectKey, targetRootPath: value.targetRootPath }
}

function countRevisions(records: readonly MemoryTransferRecordDto[]): number {
  let count = 0
  for (const record of records) count += record.revisions.length
  return count
}

function statusCountsOf(records: readonly MemoryTransferRecordDto[]): Record<MemoryStatus, number> {
  const counts: Record<MemoryStatus, number> = { active: 0, needs_review: 0, conflicted: 0, superseded: 0 }
  for (const record of records) counts[record.status] += 1
  return counts
}

function emptyComparison(records: readonly MemoryTransferRecordDto[]): MemoryTransferRecordComparison {
  return { newCount: records.length, duplicateCount: 0, conflictCount: 0, conflictSamples: [], duplicateSamples: [] }
}

function findLocalProject(service: MemoryService, projectId: string): { projectKey: string; rootPath: string | null; count: number } | undefined {
  const projectKey = service.projectKeyForId(projectId)
  if (projectKey === undefined) return undefined
  const identity = service.projectIdentity(projectKey)
  if (identity === undefined || identity.id !== projectId) return undefined
  return { projectKey, rootPath: identity.rootPath, count: service.existingStore(projectKey)?.count() ?? 0 }
}

export async function exportMemoryTransfer(service: MemoryService, request: MemoryTransferExportRequestDto, now = Date.now()): Promise<MemoryTransferExportResultDto> {
  const projectKeys = readProjectKeyList(request.projectKeys)
  if (typeof request.includeWorkHistory !== 'boolean') throw invalid('includeWorkHistory 必须是布尔值。')
  const password = readPasswordForExport(request.password)
  const projects = []
  let recordCount = 0
  let revisionCount = 0
  for (const projectKey of projectKeys) {
    const identity = service.projectIdentity(projectKey)
    if (identity === undefined) throw invalid('所选项目没有可导出的 UUID 身份。')
    const records = service.getStore(projectKey).listTransferRecords(request.includeWorkHistory)
    recordCount += records.length
    revisionCount += countRevisions(records)
    const projectName = identity.rootPath && path.basename(identity.rootPath)
    projects.push({ projectId: identity.id, ...(projectName && { projectName }), records })
  }
  if (recordCount > MEMORY_TRANSFER_MAX_RECORDS || revisionCount > MEMORY_TRANSFER_MAX_REVISIONS) throw invalid('导出内容超出限制。')
  const payload: MemoryTransferPayloadDto = { version: MEMORY_TRANSFER_VERSION, exportedAt: now, includeWorkHistory: request.includeWorkHistory, projects }
  const envelope = await sealMemoryTransferPayload(readMemoryTransferPayload(payload), password)
  return { fileName: `dsh-memory-${now}${MEMORY_TRANSFER_FILE_SUFFIX}`, envelope, projectCount: projects.length, recordCount, revisionCount }
}

export async function previewMemoryTransfer(service: MemoryService, envelope: string, password: string): Promise<MemoryTransferPreviewDto> {
  const payload = await openMemoryTransferEnvelope(envelope, password)
  let recordCount = 0
  let revisionCount = 0
  const projects: MemoryTransferPreviewProjectDto[] = []
  for (const project of payload.projects) {
    const local = findLocalProject(service, project.projectId)
    let comparison = emptyComparison(project.records)
    if (local !== undefined) comparison = service.existingStore(local.projectKey)?.compareTransferRecords(project.records) ?? comparison
    const revisionCountForProject = countRevisions(project.records)
    recordCount += project.records.length
    revisionCount += revisionCountForProject
    projects.push({
      sourceProjectId: project.projectId,
      ...(project.projectName && { projectName: project.projectName }),
      recordCount: project.records.length,
      knowledgeCount: project.records.filter(record => !record.tags.includes(WORK_HISTORY_TAG)).length,
      workHistoryCount: project.records.filter(record => record.tags.includes(WORK_HISTORY_TAG)).length,
      revisionCount: revisionCountForProject,
      statusCounts: statusCountsOf(project.records),
      existingProject: local === undefined ? null : { projectKey: local.projectKey, rootPath: local.rootPath, count: local.count },
      ...comparison,
    })
  }
  return { exportedAt: payload.exportedAt, includeWorkHistory: payload.includeWorkHistory, projectCount: projects.length, recordCount, revisionCount, projects }
}

function importStatusOf(added: number, conflicts: number): 'imported' | 'partial' | 'unchanged' | 'conflict' {
  if (added > 0 && conflicts > 0) return 'partial'
  if (added > 0) return 'imported'
  if (conflicts > 0) return 'conflict'
  return 'unchanged'
}

export async function importMemoryTransfer(service: MemoryService, request: MemoryTransferImportRequestDto): Promise<MemoryTransferImportResultDto> {
  const payload = await openMemoryTransferEnvelope(request.envelope, request.password)
  if (request.confirmed !== true) throw invalid('请先预览并确认后再导入。')
  const sourceIds = new Set(payload.projects.map(project => project.projectId))
  const targetBySource = new Map<string, MemoryTransferImportTargetDto>()
  for (const target of request.targets) {
    if (!sourceIds.has(target.sourceProjectId)) throw invalid('导入目标包含备份中不存在的项目。')
    if (targetBySource.has(target.sourceProjectId)) throw invalid('导入目标不能重复。')
    targetBySource.set(target.sourceProjectId, target)
  }
  if (targetBySource.size === 0) throw invalid('请选择要导入的项目。')
  const usedTargetKeys = new Set<string>()
  const results: MemoryTransferImportProjectResultDto[] = []
  for (const project of payload.projects) {
    if (!targetBySource.has(project.projectId)) continue
    const target = targetBySource.get(project.projectId)!
    let targetProjectId: string | null = null
    let targetProjectKey: string | null = null
    try {
      let imported: MemoryTransferRecordImportResult | undefined
      const restore = (key: string) => {
        if (usedTargetKeys.has(key)) throw invalid('多个备份项目不能导入到同一个目标项目。')
        usedTargetKeys.add(key)
        imported = service.getStore(key).importTransferRecords(project.records)
      }
      if (target.mode === 'existing') {
        if (!target.projectKey || service.projectIdentity(target.projectKey)?.id !== project.projectId) throw invalid('导入目标与备份项目的身份不匹配。')
        targetProjectId = project.projectId
        targetProjectKey = target.projectKey
        restore(targetProjectKey)
      } else {
        if (!target.rootPath) throw invalid('缺少目标目录。')
        targetProjectId = target.mode === 'bind' ? project.projectId : randomUUID()
        targetProjectKey = await service.bindProject(targetProjectId, target.rootPath, restore)
      }
      if (!imported) throw invalid('未写入项目记忆。')
      results.push({
        sourceProjectId: project.projectId, targetProjectId, targetProjectKey,
        status: importStatusOf(imported.added, imported.conflicts), added: imported.added,
        skippedDuplicates: imported.skippedDuplicates, conflicts: imported.conflicts,
      })
    } catch (error) {
      results.push({
        sourceProjectId: project.projectId, targetProjectId, targetProjectKey, status: 'failed', added: 0,
        skippedDuplicates: 0, conflicts: 0, error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  let added = 0
  let skippedDuplicates = 0
  let conflicts = 0
  for (const result of results) { added += result.added; skippedDuplicates += result.skippedDuplicates; conflicts += result.conflicts }
  return { results, added, skippedDuplicates, conflicts }
}

export async function rebindMemoryProject(service: MemoryService, request: MemoryTransferRebindRequestDto): Promise<MemoryTransferRebindResultDto> {
  const existing = service.projectKeyForId(request.projectId)
  if (!existing || !service.projectIdentity(existing)) throw invalid('未找到可重新关联的项目。')
  const projectKey = await service.bindProject(request.projectId, request.rootPath)
  return { projectId: request.projectId, projectKey }
}

export async function duplicateMemoryProject(service: MemoryService, request: MemoryTransferDuplicateRequestDto): Promise<MemoryTransferDuplicateResultDto> {
  const identity = service.projectIdentity(request.sourceProjectKey)
  if (identity === undefined) throw invalid('源项目没有可复制的 UUID 身份。')
  const records = service.getStore(request.sourceProjectKey).listTransferRecords(true)
  const forked = await service.forkProjectIdentity(request.sourceProjectKey, request.targetRootPath, key => {
    const imported = service.getStore(key).importTransferRecords(records)
    if (imported.conflicts > 0) throw invalid('复制时发现冲突，未更改原项目。')
  })
  return { projectId: forked.id, projectKey: forked.projectKey, recordCount: records.length, revisionCount: countRevisions(records) }
}

export async function handleMemoryTransferAction(service: MemoryService, body: Record<string, unknown>): Promise<unknown> {
  const action = body.action
  if (action === 'export') return exportMemoryTransfer(service, readExportRequest(body))
  if (action === 'preview') {
    const request = readPreviewRequest(body)
    return previewMemoryTransfer(service, request.envelope, request.password)
  }
  if (action === 'import') return importMemoryTransfer(service, readImportRequest(body))
  if (action === 'rebind') return rebindMemoryProject(service, readRebindRequest(body))
  if (action === 'duplicate') return duplicateMemoryProject(service, readDuplicateRequest(body))
  throw invalid('不支持的备份操作。')
}
