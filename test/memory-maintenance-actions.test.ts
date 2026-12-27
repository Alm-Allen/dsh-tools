import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyMemoryMaintenanceActions, parseMemoryMaintenanceReviewOutput, type MemoryMaintenanceReviewAction,
} from '../src/host/memory/maintenance-actions.ts'
import { MemoryService } from '../src/host/memory/service.ts'
import { MemoryStoreError, type MemoryRecord } from '../src/host/memory/store.ts'

const tempDirs: string[] = []
const cleanups: Array<() => void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-maintenance-actions-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

function contextFor(root: string) {
  return { get: (name: string) => name === 'workingDirectory' ? { get: (session: { header?: { cwd?: string } } | undefined) => session?.header?.cwd } : undefined } as never
}

async function setup() {
  const home = await tempDir('home')
  const root = await tempDir('root')
  const service = new MemoryService(contextFor(root), { home: () => home })
  cleanups.push(() => service.close())
  const agent = { id: 'main-session', session: { id: 'main-session', header: { cwd: root } } }
  const context = await service.ensureProjectContext(agent)
  return { home, root, service, agent, context, projectKey: context.projectKey, store: service.getStore(context.projectKey) }
}

async function snapshotOf(service: MemoryService, projectKey: string): Promise<MemoryRecord[]> {
  return service.getStore(projectKey).list({ knowledgeOnly: true, limit: 500 })
}

describe('parseMemoryMaintenanceReviewOutput', () => {
  it('accepts strict JSON for every action and a code fence', () => {
    const actions = [
      { kind: 'move_to_child', recordId: 'a', recordRevision: 1, targetProjectKey: 'k', confidence: 'high', reason: '归属明确' },
      { kind: 'mark_duplicate', canonicalId: 'a', canonicalRevision: 1, duplicateId: 'b', duplicateRevision: 1, confidence: 'high', reason: '完全相同' },
      { kind: 'supersede', recordId: 'a', recordRevision: 1, evidenceId: 'b', evidenceRevision: 1, confidence: 'high', reason: '有明确证据' },
      { kind: 'mark_conflict', leftId: 'a', leftRevision: 1, rightId: 'b', rightRevision: 1, confidence: 'low', reason: '两者矛盾' },
    ]
    const parsed = parseMemoryMaintenanceReviewOutput(JSON.stringify({ actions }))
    expect(parsed?.actions).toEqual(actions)
    expect(parseMemoryMaintenanceReviewOutput('\`\`\`json\n' + JSON.stringify({ actions: [] }) + '\n\`\`\`')?.actions).toEqual([])
  })

  it('rejects malformed output and unknown fields instead of guessing', () => {
    for (const text of ['', 'no', '[]', '{}', JSON.stringify({ actions: [{ kind: 'delete', recordId: 'a' }] }),
      JSON.stringify({ actions: [{ kind: 'mark_duplicate', canonicalId: 'a', canonicalRevision: 1, duplicateId: 'b', duplicateRevision: 1, confidence: 'high', reason: 'x', extra: 1 }] })]) {
      expect(parseMemoryMaintenanceReviewOutput(text)).toBeUndefined()
    }
  })
})

describe('applyMemoryMaintenanceActions exact duplicate', () => {
  it('marks only the duplicate superseded and records revision plus link', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'dup-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const b = await h.service.write(h.agent, { id: 'dup-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const action: MemoryMaintenanceReviewAction = { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'high', reason: '完全相同' }
    const report = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-duplicate', projectKey: h.projectKey, snapshot: await snapshotOf(h.service, h.projectKey), directChildren: [], actions: [action] })
    expect(report.applied).toEqual([{ kind: 'mark_duplicate', recordIds: [a.id, b.id] }])
    expect(h.store.get(b.id)).toMatchObject({ status: 'superseded', revision: 2 })
    expect(h.store.get(b.id)?.deletedAt).toBeUndefined()
    expect(h.store.previousRevision(b.id, 1)?.content).toBe('同一内容')
    expect(h.store.get(a.id)?.status).toBe('active')
    expect(h.store.listMaintenanceLinks({ recordId: b.id })).toEqual([expect.objectContaining({ kind: 'duplicate_of', targetRecordId: a.id, targetRevision: 1, taskId: 'task-duplicate' })])
  })

  it('refuses a non-exact duplicate, a different scope and a user edit after snapshot', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const b = await h.service.write(h.agent, { id: 'b', kind: 'fact', title: '另一标题', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const c = await h.service.write(h.agent, { id: 'c', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['other'] })
    const snapshot = await snapshotOf(h.service, h.projectKey)
    const actions: MemoryMaintenanceReviewAction[] = [
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'high', reason: '看上去一样' },
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: c.id, duplicateRevision: 1, confidence: 'high', reason: '跨作用域' },
    ]
    const rejected = await applyMemoryMaintenanceActions({ service: h.service, taskId: 't1', projectKey: h.projectKey, snapshot, directChildren: [], actions })
    expect(rejected.applied).toEqual([])
    expect(rejected.skipped.map(item => item.reason)).toEqual(['not_exact_duplicate', 'not_exact_duplicate'])
    expect(h.store.get(b.id)?.status).toBe('active')
    expect(h.store.get(c.id)?.status).toBe('active')

    const d = await h.service.write(h.agent, { id: 'd', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const before = await snapshotOf(h.service, h.projectKey)
    await h.service.update(h.agent, a.id, { revision: 1, content: '用户刚改了' })
    const stale = await applyMemoryMaintenanceActions({ service: h.service, taskId: 't2', projectKey: h.projectKey, snapshot: before, directChildren: [], actions: [{ kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: d.id, duplicateRevision: 1, confidence: 'high', reason: '旧快照' }] })
    expect(stale.skipped[0]?.reason).toBe('record_revision_mismatch')
    expect(h.store.get(a.id)?.content).toBe('用户刚改了')
  })
})

describe('applyMemoryMaintenanceActions supersede and conflict', () => {
  it('uses explicit evidence to supersede and marks both sides of a conflict without choosing one', async () => {
    const h = await setup()
    const old = await h.service.write(h.agent, { id: 'old', kind: 'fact', title: '旧规则', summary: '端口是 80', content: '端口是 80' })
    const evidence = await h.service.write(h.agent, { id: 'new', kind: 'decision', title: '新规则', summary: '端口是 8080', content: '端口是 8080' })
    const left = await h.service.write(h.agent, { id: 'left', kind: 'note', title: '甲说', summary: '答案是甲', content: '答案是甲' })
    const right = await h.service.write(h.agent, { id: 'right', kind: 'note', title: '乙说', summary: '答案是乙', content: '答案是乙' })
    const snapshot = await snapshotOf(h.service, h.projectKey)
    const report = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-pair', projectKey: h.projectKey, snapshot, directChildren: [], actions: [
      { kind: 'supersede', recordId: old.id, recordRevision: 1, evidenceId: evidence.id, evidenceRevision: 1, confidence: 'high', reason: '决策记录明确写了新端口' },
      { kind: 'mark_conflict', leftId: left.id, leftRevision: 1, rightId: right.id, rightRevision: 1, confidence: 'high', reason: '双方互斥且都没有证据' },
    ] })
    expect(report.applied).toHaveLength(2)
    expect(h.store.get(old.id)).toMatchObject({ status: 'superseded', revision: 2 })
    expect(h.store.get(evidence.id)?.status).toBe('active')
    expect(h.store.get(left.id)).toMatchObject({ status: 'conflicted', revision: 2 })
    expect(h.store.get(right.id)).toMatchObject({ status: 'conflicted', revision: 2 })
    expect(h.store.get(left.id)?.reason).toContain(right.id)
    expect(h.store.listMaintenanceLinks({ recordId: old.id })[0]).toMatchObject({ kind: 'superseded_by', targetRecordId: evidence.id })
    expect(h.store.listMaintenanceLinks({ recordId: left.id }).some(link => link.kind === 'conflict_with')).toBe(true)
  })
})

describe('applyMemoryMaintenanceActions move_to_child', () => {
  async function withChild() {
    const h = await setup()
    await fs.mkdir(path.join(h.root, 'child'), { recursive: true })
    const snapshot = await h.service.snapshotProjectRegistration(h.agent, ['child'])
    await h.service.registerProjects(h.agent, ['child'], snapshot)
    const children = await h.service.maintenanceDirectChildren(h.projectKey)
    expect(children.map(child => child.name)).toContain('child')
    return { ...h, child: children.find(child => child.name === 'child')! }
  }

  it('writes the target first, keeps the source as superseded with trace, and tolerates a prior target write', async () => {
    const h = await withChild()
    const source = await h.service.write(h.agent, { id: 'move-me', kind: 'fact', title: '子项目规则', summary: '子项目规则正文', content: '子项目规则正文', tags: ['子项目'], sourceSessionId: 'session-origin' })
    const snapshot = await snapshotOf(h.service, h.projectKey)
    const action: MemoryMaintenanceReviewAction = { kind: 'move_to_child', recordId: source.id, recordRevision: 1, targetProjectKey: h.child.projectKey, confidence: 'high', reason: '唯一属于子项目' }
    const report = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-move', projectKey: h.projectKey, snapshot, directChildren: [h.child], actions: [action] })
    expect(report.applied[0]).toMatchObject({ kind: 'move_to_child', targetProjectKey: h.child.projectKey })
    const targetStore = h.service.getStore(h.child.projectKey)
    expect(targetStore.get(source.id)).toMatchObject({ content: source.content, sourceSessionId: 'session-origin', status: 'active' })
    expect(h.store.get(source.id)?.status).toBe('superseded')
    expect(h.store.listMaintenanceLinks({ recordId: source.id })[0]).toMatchObject({ kind: 'moved_to', targetProjectKey: h.child.projectKey, targetRecordId: source.id })
    const targetBefore = targetStore.get(source.id)!.revision
    const again = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-move', projectKey: h.projectKey, snapshot, directChildren: [h.child], actions: [action] })
    expect(again.applied).toEqual([])
    expect(targetStore.get(source.id)!.revision).toBe(targetBefore)
  })

  it('recovers after a target write without source commit and rolls back a copied record when source CAS fails', async () => {
    const h = await withChild()
    const source = await h.service.write(h.agent, { id: 'leftover', kind: 'fact', title: '遗留副本', summary: '正文', content: '正文' })
    const snapshot = await snapshotOf(h.service, h.projectKey)
    const targetStore = h.service.getStore(h.child.projectKey)
    targetStore.writeMaintenanceRecord({ id: source.id, kind: source.kind, title: source.title, summary: source.summary, content: source.content, tags: [...source.tags], status: 'active', reason: '上次写到一半', sourceSessionId: source.sourceSessionId })
    const action: MemoryMaintenanceReviewAction = { kind: 'move_to_child', recordId: source.id, recordRevision: 1, targetProjectKey: h.child.projectKey, confidence: 'high', reason: '续做' }
    const recovered = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-recover', projectKey: h.projectKey, snapshot, directChildren: [h.child], actions: [action] })
    expect(recovered.applied).toHaveLength(1)
    expect(h.store.get(source.id)?.status).toBe('superseded')

    const other = await h.service.write(h.agent, { id: 'rollback-me', kind: 'fact', title: '失败回滚', summary: '正文', content: '正文' })
    const before = await snapshotOf(h.service, h.projectKey)
    const spy = vi.spyOn(h.store, 'applyMaintenanceChanges').mockImplementation(() => { throw new MemoryStoreError('项目记忆 x 已变化，请重新读取。') })
    const failed = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-rollback', projectKey: h.projectKey, snapshot: before, directChildren: [h.child], actions: [{ kind: 'move_to_child', recordId: other.id, recordRevision: 1, targetProjectKey: h.child.projectKey, confidence: 'high', reason: '测试' }] })
    spy.mockRestore()
    expect(failed.skipped[0]?.reason).toBe('record_revision_mismatch')
    expect(targetStore.get(other.id)).toBeUndefined()
    expect(h.store.get(other.id)?.status).toBe('active')
  })

  it('does not write the target when the source changed after the snapshot', async () => {
    const h = await withChild()
    const source = await h.service.write(h.agent, { id: 'changing', kind: 'fact', title: '会变', summary: '原文', content: '原文' })
    const snapshot = await snapshotOf(h.service, h.projectKey)
    await h.service.update(h.agent, source.id, { revision: 1, content: '用户编辑后' })
    const report = await applyMemoryMaintenanceActions({ service: h.service, taskId: 'task-race', projectKey: h.projectKey, snapshot, directChildren: [h.child], actions: [{ kind: 'move_to_child', recordId: source.id, recordRevision: 1, targetProjectKey: h.child.projectKey, confidence: 'high', reason: '旧快照' }] })
    expect(report.skipped[0]?.reason).toBe('record_revision_mismatch')
    expect(h.service.getStore(h.child.projectKey).get(source.id)).toBeUndefined()
    expect(h.store.get(source.id)?.content).toBe('用户编辑后')
  })
})
