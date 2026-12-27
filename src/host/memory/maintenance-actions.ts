import { z } from 'zod'
import type { MemoryMaintenanceDirectChild, MemoryService } from './service.ts'
import { MemoryStoreError, type MemoryRecord } from './store.ts'

export const MEMORY_MAINTENANCE_REVIEW_ACTION_KINDS = ['move_to_child', 'mark_duplicate', 'supersede', 'mark_conflict'] as const
export type MemoryMaintenanceReviewActionKind = typeof MEMORY_MAINTENANCE_REVIEW_ACTION_KINDS[number]

const reviewActionCommon = {
  confidence: z.enum(['high', 'low']),
  reason: z.string().trim().min(1).max(500),
}

const moveToChildSchema = z.strictObject({
  kind: z.literal('move_to_child'), recordId: z.string().trim().min(1), recordRevision: z.number().int().min(1),
  targetProjectKey: z.string().trim().min(1), ...reviewActionCommon,
})
const markDuplicateSchema = z.strictObject({
  kind: z.literal('mark_duplicate'), canonicalId: z.string().trim().min(1), canonicalRevision: z.number().int().min(1),
  duplicateId: z.string().trim().min(1), duplicateRevision: z.number().int().min(1), ...reviewActionCommon,
})
const supersedeSchema = z.strictObject({
  kind: z.literal('supersede'), recordId: z.string().trim().min(1), recordRevision: z.number().int().min(1),
  evidenceId: z.string().trim().min(1), evidenceRevision: z.number().int().min(1), ...reviewActionCommon,
})
const markConflictSchema = z.strictObject({
  kind: z.literal('mark_conflict'), leftId: z.string().trim().min(1), leftRevision: z.number().int().min(1),
  rightId: z.string().trim().min(1), rightRevision: z.number().int().min(1), ...reviewActionCommon,
})

export const memoryMaintenanceReviewActionSchema = z.discriminatedUnion('kind', [
  moveToChildSchema, markDuplicateSchema, supersedeSchema, markConflictSchema,
])
export const memoryMaintenanceReviewOutputSchema = z.strictObject({
  actions: z.array(memoryMaintenanceReviewActionSchema).max(100),
})
export type MemoryMaintenanceReviewAction = z.infer<typeof memoryMaintenanceReviewActionSchema>
export interface MemoryMaintenanceReviewDecision { readonly actions: readonly MemoryMaintenanceReviewAction[] }

/** 解析独立维护模型的严格 JSON 输出；允许一层 markdown 代码围栏。 */
export function parseMemoryMaintenanceReviewOutput(text: string): MemoryMaintenanceReviewDecision | undefined {
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')
  try {
    const parsed = memoryMaintenanceReviewOutputSchema.safeParse(JSON.parse(trimmed))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

export interface MemoryMaintenanceActionReportEntry {
  readonly kind: MemoryMaintenanceReviewActionKind
  readonly recordIds: readonly string[]
  readonly targetProjectKey?: string
}
export interface MemoryMaintenanceActionSkip {
  readonly kind: MemoryMaintenanceReviewActionKind
  readonly recordIds: readonly string[]
  readonly reason: string
}
export interface MemoryMaintenanceActionReport {
  readonly applied: readonly MemoryMaintenanceActionReportEntry[]
  readonly skipped: readonly MemoryMaintenanceActionSkip[]
}

export interface MemoryMaintenanceApplyInput {
  readonly service: MemoryService
  readonly taskId: string
  readonly projectKey: string
  readonly snapshot: readonly MemoryRecord[]
  readonly directChildren: readonly MemoryMaintenanceDirectChild[]
  readonly actions: readonly MemoryMaintenanceReviewAction[]
  readonly assertActive?: () => void
}

export function recordIdsOf(action: MemoryMaintenanceReviewAction): string[] {
  switch (action.kind) {
    case 'move_to_child': return [action.recordId]
    case 'mark_duplicate': return [action.canonicalId, action.duplicateId]
    case 'supersede': return [action.recordId, action.evidenceId]
    case 'mark_conflict': return [action.leftId, action.rightId]
  }
}

function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}

function sameScope(left: MemoryRecord, right: MemoryRecord): boolean {
  return left.kind === right.kind && sameTags(left.tags, right.tags)
}

function exactDuplicate(left: MemoryRecord, right: MemoryRecord): boolean {
  return sameScope(left, right) && left.title.trim() === right.title.trim()
    && left.summary.trim() === right.summary.trim() && left.content.trim() === right.content.trim()
}

function sameMovedCopy(existing: MemoryRecord, source: MemoryRecord): boolean {
  return existing.kind === source.kind && existing.title === source.title && existing.summary === source.summary
    && existing.content === source.content && sameTags(existing.tags, source.tags)
    && existing.sourceSessionId === source.sourceSessionId && existing.status === source.status
}

function snapshotRecord(snapshot: readonly MemoryRecord[], id: string, revision: number): MemoryRecord | undefined {
  const record = snapshot.find(item => item.id === id)
  return record !== undefined && record.revision === revision ? record : undefined
}

function liveRecord(store: { get(id: string): MemoryRecord | undefined }, id: string, revision: number): MemoryRecord | undefined {
  const record = store.get(id)
  return record !== undefined && record.revision === revision ? record : undefined
}

function actionProblem(input: MemoryMaintenanceApplyInput, action: MemoryMaintenanceReviewAction): string | undefined {
  if (action.kind === 'move_to_child') {
    const source = snapshotRecord(input.snapshot, action.recordId, action.recordRevision)
    if (source === undefined) return 'record_revision_mismatch'
    if (source.status !== 'active') return 'record_not_active'
    if (!input.directChildren.some(child => child.projectKey === action.targetProjectKey)) return 'target_not_direct_child'
    return undefined
  }
  if (action.kind === 'mark_duplicate') {
    const canonical = snapshotRecord(input.snapshot, action.canonicalId, action.canonicalRevision)
    const duplicate = snapshotRecord(input.snapshot, action.duplicateId, action.duplicateRevision)
    if (canonical === undefined || duplicate === undefined) return 'record_revision_mismatch'
    if (canonical.id === duplicate.id) return 'same_record'
    if (canonical.status !== 'active' || duplicate.status !== 'active') return 'record_not_active'
    if (!exactDuplicate(canonical, duplicate)) return 'not_exact_duplicate'
    return undefined
  }
  if (action.kind === 'supersede') {
    const record = snapshotRecord(input.snapshot, action.recordId, action.recordRevision)
    const evidence = snapshotRecord(input.snapshot, action.evidenceId, action.evidenceRevision)
    if (record === undefined || evidence === undefined) return 'record_revision_mismatch'
    if (record.id === evidence.id) return 'same_record'
    if (record.status !== 'active' || evidence.status !== 'active') return 'record_not_active'
    if (exactDuplicate(record, evidence)) return 'not_new_evidence'
    return undefined
  }
  const left = snapshotRecord(input.snapshot, action.leftId, action.leftRevision)
  const right = snapshotRecord(input.snapshot, action.rightId, action.rightRevision)
  if (left === undefined || right === undefined) return 'record_revision_mismatch'
  if (left.id === right.id) return 'same_record'
  if (left.status !== 'active' || right.status !== 'active') return 'record_not_active'
  if (exactDuplicate(left, right)) return 'not_conflict'
  return undefined
}

export function checkMemoryMaintenanceReviewAction(input: MemoryMaintenanceApplyInput, action: MemoryMaintenanceReviewAction): string | undefined {
  return actionProblem(input, action)
}

function reasonFor(action: MemoryMaintenanceReviewAction, other?: MemoryRecord, target?: MemoryMaintenanceDirectChild): string {
  const detail = action.reason.trim()
  if (action.kind === 'move_to_child') return '维护复核：已迁移到直接子项目 ' + (target?.name ?? '') + '（' + detail + '）'
  if (action.kind === 'mark_duplicate') return '维护复核：与同项目记录 ' + (other?.id ?? action.canonicalId) + ' 内容重复（' + detail + '）'
  if (action.kind === 'supersede') return '维护复核：被记录 ' + (other?.id ?? action.evidenceId) + ' 的明确证据取代（' + detail + '）'
  return '维护复核：与记录 ' + (other?.id ?? action.rightId) + ' 矛盾（' + detail + '）'
}

async function applyMoveToChild(input: MemoryMaintenanceApplyInput, action: Extract<MemoryMaintenanceReviewAction, { kind: 'move_to_child' }>): Promise<string | undefined> {
  const children = await input.service.maintenanceDirectChildren(input.projectKey)
  input.assertActive?.()
  const sourceStore = input.service.getStore(input.projectKey)
  const source = liveRecord(sourceStore, action.recordId, action.recordRevision)
  if (source === undefined) return 'record_revision_mismatch'
  if (source.status !== 'active') return 'record_not_active'
  const target = children.find(child => child.projectKey === action.targetProjectKey)
  if (target === undefined) return 'target_not_direct_child'
  const targetStore = input.service.getStore(target.projectKey)
  let existing = targetStore.get(source.id)
  let created: MemoryRecord | undefined

  if (existing === undefined) {
    try {
      created = targetStore.writeMaintenanceRecord({
        id: source.id, kind: source.kind, title: source.title, summary: source.summary, content: source.content,
        tags: [...source.tags], status: 'active',
        reason: '维护复核：从上级项目记录 ' + source.id + ' 迁移（' + action.reason + '）',
        ...(source.sourceSessionId === undefined ? {} : { sourceSessionId: source.sourceSessionId }),
      })
    } catch {
      return 'target_write_failed'
    }
    existing = created
  }
  if (existing === undefined || !sameMovedCopy(existing, source)) {
    if (created !== undefined) targetStore.rollbackMaintenanceInsert(created.id, created.revision)
    return 'target_record_conflict'
  }

  try {
    sourceStore.applyMaintenanceChanges({
      updates: [{ recordId: source.id, revision: action.recordRevision, patch: { status: 'superseded', reason: reasonFor(action, undefined, target) } }],
      links: [{
        kind: 'moved_to', sourceRecordId: source.id, sourceRevision: action.recordRevision,
        targetProjectKey: target.projectKey, targetRecordId: existing.id, targetRevision: existing.revision,
        taskId: input.taskId, reason: action.reason.trim(),
      }],
    })
  } catch (error) {
    if (created !== undefined) targetStore.rollbackMaintenanceInsert(created.id, created.revision)
    return error instanceof MemoryStoreError && error.message.includes('已变化') ? 'record_revision_mismatch' : 'source_update_failed'
  }
  return undefined
}

function applySameStoreActions(input: MemoryMaintenanceApplyInput, action: Exclude<MemoryMaintenanceReviewAction, { kind: 'move_to_child' }>): string | undefined {
  const store = input.service.getStore(input.projectKey)
  if (action.kind === 'mark_duplicate') {
    const canonical = liveRecord(store, action.canonicalId, action.canonicalRevision)
    const duplicate = liveRecord(store, action.duplicateId, action.duplicateRevision)
    if (canonical === undefined || duplicate === undefined) return 'record_revision_mismatch'
    if (!exactDuplicate(canonical, duplicate)) return 'not_exact_duplicate'
    try {
      store.applyMaintenanceChanges({
        updates: [{ recordId: duplicate.id, revision: duplicate.revision, patch: { status: 'superseded', reason: reasonFor(action, canonical) } }],
        links: [{
          kind: 'duplicate_of', sourceRecordId: duplicate.id, sourceRevision: duplicate.revision,
          targetProjectKey: input.projectKey, targetRecordId: canonical.id, targetRevision: canonical.revision,
          taskId: input.taskId, reason: action.reason.trim(),
        }],
      })
    } catch (error) { return error instanceof MemoryStoreError && error.message.includes('已变化') ? 'record_revision_mismatch' : 'store_update_failed' }
    return undefined
  }
  if (action.kind === 'supersede') {
    const record = liveRecord(store, action.recordId, action.recordRevision)
    const evidence = liveRecord(store, action.evidenceId, action.evidenceRevision)
    if (record === undefined || evidence === undefined) return 'record_revision_mismatch'
    try {
      store.applyMaintenanceChanges({
        updates: [{ recordId: record.id, revision: record.revision, patch: { status: 'superseded', reason: reasonFor(action, evidence) } }],
        links: [{
          kind: 'superseded_by', sourceRecordId: record.id, sourceRevision: record.revision,
          targetProjectKey: input.projectKey, targetRecordId: evidence.id, targetRevision: evidence.revision,
          taskId: input.taskId, reason: action.reason.trim(),
        }],
      })
    } catch (error) { return error instanceof MemoryStoreError && error.message.includes('已变化') ? 'record_revision_mismatch' : 'store_update_failed' }
    return undefined
  }
  const left = liveRecord(store, action.leftId, action.leftRevision)
  const right = liveRecord(store, action.rightId, action.rightRevision)
  if (left === undefined || right === undefined) return 'record_revision_mismatch'
  try {
    store.applyMaintenanceChanges({
      updates: [
        { recordId: left.id, revision: left.revision, patch: { status: 'conflicted', reason: reasonFor({ ...action, rightId: right.id } as typeof action, right) } },
        { recordId: right.id, revision: right.revision, patch: { status: 'conflicted', reason: reasonFor({ ...action, leftId: left.id } as typeof action, left) } },
      ],
      links: [
        { kind: 'conflict_with', sourceRecordId: left.id, sourceRevision: left.revision, targetProjectKey: input.projectKey, targetRecordId: right.id, targetRevision: right.revision, taskId: input.taskId, reason: action.reason.trim() },
        { kind: 'conflict_with', sourceRecordId: right.id, sourceRevision: right.revision, targetProjectKey: input.projectKey, targetRecordId: left.id, targetRevision: left.revision, taskId: input.taskId, reason: action.reason.trim() },
      ],
    })
  } catch (error) { return error instanceof MemoryStoreError && error.message.includes('已变化') ? 'record_revision_mismatch' : 'store_update_failed' }
  return undefined
}

/** 只执行模型给出的高把握建议；每条动作都再次检查当前修订，失败时保留原记录。 */
export async function applyMemoryMaintenanceActions(input: MemoryMaintenanceApplyInput): Promise<MemoryMaintenanceActionReport> {
  const applied: MemoryMaintenanceActionReportEntry[] = []
  const skipped: MemoryMaintenanceActionSkip[] = []
  for (const action of input.actions) {
    input.assertActive?.()
    if (action.confidence !== 'high') continue
    const ids = recordIdsOf(action)
    const problem = actionProblem(input, action)
    if (problem !== undefined) { skipped.push({ kind: action.kind, recordIds: ids, reason: problem }); continue }
    const outcome = action.kind === 'move_to_child' ? await applyMoveToChild(input, action) : applySameStoreActions(input, action)
    if (outcome !== undefined) { skipped.push({ kind: action.kind, recordIds: ids, reason: outcome }); continue }
    if (action.kind === 'move_to_child') applied.push({ kind: action.kind, recordIds: ids, targetProjectKey: action.targetProjectKey })
    else applied.push({ kind: action.kind, recordIds: ids })
  }
  return { applied, skipped }
}
