import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryMaintenanceStore, type MemoryMaintenanceQuestion } from '../src/host/memory/maintenance-store.ts'
import { enqueueMemoryReview, handleMemoryReviewTask, MEMORY_REVIEW_MAX_RECORDS, MEMORY_REVIEW_TASK_KIND } from '../src/host/memory/maintenance-review.ts'
import { MemoryService } from '../src/host/memory/service.ts'

const tempDirs: string[] = []
const cleanups: Array<() => void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-maintenance-review-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

function contextFor(root: string) {
  return { get: (name: string) => name === 'workingDirectory' ? { get: (session: { header?: { cwd?: string } } | undefined) => session?.header?.cwd } : undefined } as never
}

async function setup() {
  const home = await tempDir('home')
  const root = await tempDir('root')
  const clock = { now: 1_000_000 }
  const service = new MemoryService(contextFor(root), { home: () => home, now: () => clock.now })
  const store = new MemoryMaintenanceStore({ home: () => home, now: () => clock.now })
  cleanups.push(() => service.close())
  cleanups.push(() => store.close())
  const agent = { id: 'main-session', session: { id: 'main-session', header: { cwd: root } } }
  const context = await service.ensureProjectContext(agent)
  return { home, root, clock, service, store, agent, context, projectKey: context.projectKey }
}

function claimReview(store: MemoryMaintenanceStore) {
  const task = store.claimNext({ leaseOwner: 'review-test', leaseMs: 100_000 })
  if (task === undefined) throw new Error('expected a claimable memory-review task')
  return task
}

function emptyResponse() { return JSON.stringify({ actions: [] }) }

function actionResponse(actions: unknown[]) { return JSON.stringify({ actions }) }

async function markBaselineReviewed(h: Awaited<ReturnType<typeof setup>>) {
  const memoryStore = h.service.getStore(h.projectKey)
  memoryStore.advanceMaintenanceReviewCursor(memoryStore.latestMaintenanceChangeSeq())
}

describe('MemoryService.onMaintenanceChange', () => {
  it('notifies on record changes and subproject registration, and stops after unsubscribe', async () => {
    const h = await setup()
    const received: string[] = []
    const off = h.service.onMaintenanceChange(projectKey => received.push(projectKey))
    const record = await h.service.write(h.agent, { id: 'notice-me', kind: 'fact', title: '通知', summary: '通知内容', content: '通知内容' })
    expect(received).toEqual([h.projectKey])
    received.length = 0
    await h.service.update(h.agent, record.id, { revision: 1, content: '通知内容二' })
    expect(received).toEqual([h.projectKey])
    received.length = 0
    await fs.mkdir(path.join(h.root, 'child'), { recursive: true })
    const snapshot = await h.service.snapshotProjectRegistration(h.agent, ['child'])
    await h.service.registerProjects(h.agent, ['child'], snapshot)
    expect(received).toContain(h.projectKey)
    received.length = 0
    off()
    await h.service.update(h.agent, record.id, { content: '通知内容三' })
    expect(received).toEqual([])
  })
})

describe('enqueueMemoryReview and handleMemoryReviewTask', () => {
  it('enqueues the first full review, applies nothing for an empty answer, then reviews only the next change', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'same-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    const b = await h.service.write(h.agent, { id: 'same-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容', tags: ['scope'] })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const pending = h.store.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })
    expect(pending).toHaveLength(1)
    const task = claimReview(h.store)
    const request = vi.fn(async (system: string, input: Record<string, unknown>) => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.store.get(task.id)?.state).toBe('completed')
    expect(request).toHaveBeenCalledTimes(1)
    const firstInput = request.mock.calls[0]![1] as Record<string, unknown>
    expect(firstInput.mode).toBe('full')
    expect((firstInput.records as Array<{ id: string }>).map(record => record.id).sort()).toEqual([a.id, b.id].sort())
    expect(JSON.stringify(firstInput)).not.toContain(h.root)
    expect(JSON.stringify(firstInput)).not.toContain('main-session')
    expect(JSON.stringify(firstInput)).not.toContain('updatedAt')
    expect(h.service.getStore(h.projectKey).hasPendingMaintenanceReview()).toBe(false)
    expect(h.service.getStore(h.projectKey).getMaintenanceReviewState().initialized).toBe(true)

    const changed = await h.service.write(h.agent, { id: 'same-c', kind: 'note', title: '新一条', summary: '后来写的', content: '后来写的' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const nextPending = h.store.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })
    expect(nextPending).toHaveLength(1)
    const nextTask = claimReview(h.store)
    const nextRequest = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: nextTask, signal: new AbortController().signal, request: nextRequest })
    const nextInput = nextRequest.mock.calls[0]![1] as Record<string, unknown>
    expect(nextInput.mode).toBe('incremental')
    expect(nextInput.focusRecordIds).toContain(changed.id)
  })

  it('turns a direct child registration into a full review whose move writes the child first and supersedes the parent record', async () => {
    const h = await setup()
    const source = await h.service.write(h.agent, { id: 'to-child', kind: 'fact', title: '子项目规则', summary: '属于子项目', content: '属于子项目', tags: ['scope'] })
    await markBaselineReviewed(h)
    await fs.mkdir(path.join(h.root, 'child'), { recursive: true })
    const registration = await h.service.snapshotProjectRegistration(h.agent, ['child'])
    await h.service.registerProjects(h.agent, ['child'], registration)
    const child = (await h.service.maintenanceDirectChildren(h.projectKey)).find(item => item.name === 'child')!
    expect(child).toBeDefined()
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async (_system: string, input: Record<string, unknown>) => actionResponse([{
      kind: 'move_to_child', recordId: source.id, recordRevision: source.revision, targetProjectKey: child.projectKey,
      confidence: 'high', reason: '记录明确说明只适用于该目录',
    }]))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    const sent = request.mock.calls[0]![1] as Record<string, unknown>
    expect(sent.mode).toBe('full')
    expect(JSON.stringify(sent)).toContain('child')
    expect(h.store.get(task.id)?.state).toBe('completed')
    expect(h.service.getStore(h.projectKey).get(source.id)?.status).toBe('superseded')
    expect(h.service.getStore(child.projectKey).get(source.id)?.content).toBe('属于子项目')
    expect(h.service.getStore(h.projectKey).listMaintenanceLinks({ recordId: source.id })[0]?.kind).toBe('moved_to')
  })

  it('combines low-confidence suggestions into one persistent question and handles the answer without another model call', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'low-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    const b = await h.service.write(h.agent, { id: 'low-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const lowActions = [
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'low', reason: '可能是重复' },
      { kind: 'mark_duplicate', canonicalId: b.id, canonicalRevision: 1, duplicateId: a.id, duplicateRevision: 1, confidence: 'low', reason: '另一个方向' },
    ]
    const request = vi.fn(async () => actionResponse(lowActions))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.store.get(task.id)?.state).toBe('waiting_user')
    const question = h.store.listQuestions({ taskId: task.id, state: 'open' })[0] as MemoryMaintenanceQuestion
    expect(question).toBeDefined()
    expect(question.prompt).toContain('2 项')
    const options = question.options as Array<{ label: string; value: string }>
    expect(options.some(option => option.value === 'accept')).toBe(true)
    expect(h.service.getStore(h.projectKey).get(a.id)?.status).toBe('active')
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('active')
    expect(h.service.getStore(h.projectKey).hasPendingMaintenanceReview()).toBe(false)

    const answer = options.find(option => option.value === 'accept')!
    h.store.answerQuestion(question.id, question.revision, { choice: answer.value })
    const resumed = claimReview(h.store)
    const neverCalled = vi.fn(async () => { throw new Error('must not ask the model again') })
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: resumed, signal: new AbortController().signal, request: neverCalled })
    expect(neverCalled).not.toHaveBeenCalled()
    expect(h.store.get(task.id)?.state).toBe('completed')
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('superseded')
  })

  it('keeps a low-confidence question and records chosen keep as no change', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'keep-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    const b = await h.service.write(h.agent, { id: 'keep-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => actionResponse([{ kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'low', reason: '待确认' }]))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    const question = h.store.listQuestions({ taskId: task.id, state: 'open' })[0]!
    h.store.answerQuestion(question.id, question.revision, { choice: 'keep' })
    const resumed = claimReview(h.store)
    const neverCalled = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: resumed, signal: new AbortController().signal, request: neverCalled })
    expect(neverCalled).not.toHaveBeenCalled()
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('active')
    expect(h.store.get(task.id)?.state).toBe('completed')
  })

  it('does not overwrite a user edit made while the model request is in flight and queues a new review', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'race-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    const b = await h.service.write(h.agent, { id: 'race-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => {
      await h.service.update(h.agent, a.id, { revision: 1, content: '用户并发编辑' })
      return actionResponse([{ kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'high', reason: '旧快照' }])
    })
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.service.getStore(h.projectKey).get(a.id)?.content).toBe('用户并发编辑')
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('active')
    const result = h.store.get(task.id)?.result as { skipped?: Array<{ reason: string }> } | null
    expect(result?.skipped?.some(item => item.reason === 'record_revision_mismatch')).toBe(true)
    expect(h.store.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })).toHaveLength(1)
  })

  it('retries invalid output, survives a store reopen, and recovers on the next claim', async () => {
    const h = await setup()
    await h.service.write(h.agent, { id: 'retry-me', kind: 'fact', title: '重试', summary: '重试内容', content: '重试内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const invalid = vi.fn(async () => 'not json')
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request: invalid })
    expect(h.store.get(task.id)).toMatchObject({ state: 'failed', retryable: true, lastError: 'invalid_output', attempts: 1 })

    h.store.close()
    const reopened = new MemoryMaintenanceStore({ filePath: h.store.filePath, now: () => h.clock.now })
    cleanups.push(() => reopened.close())
    expect(reopened.get(task.id)?.state).toBe('failed')
    h.clock.now += 60_000
    const retried = claimReview(reopened)
    expect(retried.attempts).toBe(2)
    const ok = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: reopened, task: retried, signal: new AbortController().signal, request: ok })
    expect(reopened.get(task.id)?.state).toBe('completed')
  })

  it('records fixed error codes for thrown requests and pre-aborted signals without leaking messages', async () => {
    const h = await setup()
    await h.service.write(h.agent, { id: 'err-me', kind: 'fact', title: '错误', summary: '错误内容', content: '错误内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const thrown = vi.fn(async () => { throw new Error('sk-secret-user-content') })
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request: thrown })
    expect(h.store.get(task.id)?.lastError).toBe('request_failed')
    expect(JSON.stringify(h.store.get(task.id))).not.toContain('sk-secret')

    h.clock.now += 60_000
    const retried = claimReview(h.store)
    const aborted = new AbortController()
    aborted.abort()
    const never = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: retried, signal: aborted.signal, request: never })
    expect(never).not.toHaveBeenCalled()
    expect(h.store.get(task.id)?.lastError).toBe('request_aborted')
    expect(h.store.get(task.id)?.state).toBe('failed')
  })

  it('pages an initial full review beyond 500 records in bounded unique batches and survives reopen', async () => {
    const h = await setup()
    for (let index = 0; index < 505; index++) {
      h.clock.now += 1
      await h.service.write(h.agent, { id: 'bulk-' + String(index).padStart(3, '0'), kind: 'fact', title: '批量记录 ' + index, content: '批量正文 ' + index })
    }
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const firstTask = claimReview(h.store)
    const firstRequest = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: firstTask, signal: new AbortController().signal, request: firstRequest })
    const firstInput = firstRequest.mock.calls[0]![1] as Record<string, unknown>
    const firstIds = (firstInput.records as Array<{ id: string }>).map(record => record.id)
    expect(firstInput.mode).toBe('full')
    expect(firstIds).toHaveLength(MEMORY_REVIEW_MAX_RECORDS)
    expect(new Set(firstIds).size).toBe(MEMORY_REVIEW_MAX_RECORDS)
    expect(firstIds).toContain('bulk-000')
    expect(firstIds).not.toContain('bulk-504')
    expect(h.store.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })).toHaveLength(1)

    h.service.close()
    h.store.close()
    const service = new MemoryService(contextFor(h.root), { home: () => h.home, now: () => h.clock.now })
    const reopened = new MemoryMaintenanceStore({ filePath: h.store.filePath, now: () => h.clock.now })
    cleanups.push(() => service.close())
    cleanups.push(() => reopened.close())
    const seenIds = new Set(firstIds)
    for (;;) {
      const task = reopened.claimNext({ leaseOwner: 'review-test-reopen', leaseMs: 100_000 })
      if (task === undefined) break
      const request = vi.fn(async () => emptyResponse())
      await handleMemoryReviewTask({ service, store: reopened, task, signal: new AbortController().signal, request })
      const input = request.mock.calls[0]![1] as Record<string, unknown>
      const ids = (input.records as Array<{ id: string }>).map(record => record.id)
      expect(ids.length).toBeLessThanOrEqual(MEMORY_REVIEW_MAX_RECORDS)
      for (const id of ids) expect(seenIds.has(id)).toBe(false)
      for (const id of ids) seenIds.add(id)
    }
    expect(seenIds.size).toBe(505)
    expect(reopened.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })).toHaveLength(0)

    h.clock.now += 1
    const changed = await service.update(h.agent, 'bulk-020', { revision: 1, content: '只更新这一条独特内容' })
    enqueueMemoryReview(service, reopened, h.projectKey)
    const incrementalTask = reopened.claimNext({ leaseOwner: 'review-test-reopen', leaseMs: 100_000 })!
    const incrementalRequest = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service, store: reopened, task: incrementalTask, signal: new AbortController().signal, request: incrementalRequest })
    const incrementalInput = incrementalRequest.mock.calls[0]![1] as Record<string, unknown>
    const incrementalIds = (incrementalInput.records as Array<{ id: string }>).map(record => record.id)
    expect(incrementalInput.mode).toBe('incremental')
    expect(incrementalInput.focusRecordIds).toEqual([changed.id])
    expect(incrementalIds).toContain(changed.id)
    expect(incrementalIds.length).toBeLessThan(MEMORY_REVIEW_MAX_RECORDS)
  })

  it('filters forged low-confidence actions against the original snapshot before asking the user', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'forged-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    const b = await h.service.write(h.agent, { id: 'forged-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => actionResponse([
      { kind: 'mark_duplicate', canonicalId: 'ghost-record', canonicalRevision: 1, duplicateId: a.id, duplicateRevision: 1, confidence: 'low', reason: '伪造 ID' },
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'low', reason: '真实候选' },
    ]))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.store.get(task.id)?.state).toBe('waiting_user')
    const question = h.store.listQuestions({ taskId: task.id, state: 'open' })[0]!
    expect(question.prompt).toContain('1 项')
    expect(JSON.stringify(question.options)).not.toContain('ghost-record')
    expect(JSON.stringify(question.options)).toContain(a.id)
  })

  it('does not open a question when every low-confidence action is forged', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'all-forged-a', kind: 'fact', title: '事实', content: '内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => actionResponse([
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 99, duplicateId: 'no-such-record', duplicateRevision: 1, confidence: 'low', reason: '伪造' },
    ]))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.store.get(task.id)?.state).toBe('completed')
    expect(h.store.listQuestions({ taskId: task.id })).toHaveLength(0)
  })

  it('re-reads low-confidence targets by id on acceptance and rejects an edited revision', async () => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'confirm-a', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    const b = await h.service.write(h.agent, { id: 'confirm-b', kind: 'fact', title: '同一事实', summary: '同一内容', content: '同一内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => actionResponse([
      { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, confidence: 'low', reason: '待确认' },
    ]))
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    const question = h.store.listQuestions({ taskId: task.id, state: 'open' })[0]!
    const option = (question.options as Array<{ value: string }>).find(item => item.value === 'accept')!
    await h.service.update(h.agent, a.id, { revision: 1, content: '用户并发编辑后的正文' })
    h.store.answerQuestion(question.id, question.revision, { choice: option.value })
    const resumed = claimReview(h.store)
    const neverCalled = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service: h.service, store: h.store, task: resumed, signal: new AbortController().signal, request: neverCalled })
    expect(neverCalled).not.toHaveBeenCalled()
    expect(h.service.getStore(h.projectKey).get(a.id)?.content).toBe('用户并发编辑后的正文')
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('active')
    const result = h.store.get(task.id)?.result as { choice?: string; skipped?: number } | null
    expect(result?.choice).toBe('accepted')
    expect(result?.skipped).toBe(1)
    expect(h.store.list({ kind: MEMORY_REVIEW_TASK_KIND, state: 'pending' })).toHaveLength(1)
  })

  it('keeps later batches moving while a question is open and ignores changes to context alone', async () => {
    const h = await setup()
    const fact = { kind: 'fact' as const, title: '相同事实', content: '相同内容' }
    const a = await h.service.write(h.agent, { ...fact, id: 'context-a' })
    const b = await h.service.write(h.agent, { ...fact, id: 'context-b' })
    const action = { kind: 'mark_duplicate', canonicalId: a.id, canonicalRevision: 1, duplicateId: b.id, duplicateRevision: 1, reason: '重复' }
    const input = { service: h.service, store: h.store, signal: new AbortController().signal }
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const first = claimReview(h.store)
    await handleMemoryReviewTask({ ...input, task: first, request: async () => {
      enqueueMemoryReview(h.service, h.store, h.projectKey)
      expect(h.store.list({ state: 'pending' })).toHaveLength(0)
      return actionResponse([{ ...action, confidence: 'low' }])
    } })
    await h.service.write(h.agent, { ...fact, id: 'new-focus' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const second = claimReview(h.store)
    await handleMemoryReviewTask({ ...input, task: second, request: async () =>
      actionResponse([{ ...action, confidence: 'high' }]) })
    expect(h.store.get(first.id)?.state).toBe('waiting_user')
    expect(h.store.get(second.id)?.result).toMatchObject({ skipped: [{ reason: 'outside_focus' }] })
    expect(h.service.getStore(h.projectKey).get(b.id)?.status).toBe('active')
  })

  it.each(['expired', 'aborted', 'detached'])('rejects late model results when the task is %s', async mode => {
    const h = await setup()
    const a = await h.service.write(h.agent, { id: 'late-a', kind: 'fact', title: '原文', content: '旧规则' })
    const b = await h.service.write(h.agent, { id: 'late-b', kind: 'fact', title: '证据', content: '新规则' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const controller = new AbortController()
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: controller.signal, request: async () => {
      if (mode === 'expired') h.clock.now = task.leaseUntil!
      if (mode === 'aborted') controller.abort()
      if (mode === 'detached') await fs.unlink(path.join(h.root, '.dsh', 'memory-id'))
      return actionResponse([{ kind: 'supersede', recordId: a.id, recordRevision: 1, evidenceId: b.id, evidenceRevision: 1, confidence: 'high', reason: '替代' }])
    } })
    expect(h.service.getStore(h.projectKey).get(a.id)?.status).toBe('active')
    expect(h.service.getStore(h.projectKey).hasPendingMaintenanceReview()).toBe(true)
  })

  it('does not let a stale lease holder write after another worker claims the task', async () => {
    const h = await setup()
    await h.service.write(h.agent, { id: 'stale-lease', kind: 'fact', title: '租约', content: '租约内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    let otherTask: ReturnType<typeof h.store.claimNext>
    const request = vi.fn(async () => {
      h.clock.now += 200_000
      h.store.recoverExpired(h.clock.now)
      h.clock.now += 60_000
      otherTask = h.store.claimNext({ leaseOwner: 'other-worker', leaseMs: 100_000 })
      return emptyResponse()
    })
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(otherTask?.state).toBe('running')
    expect(otherTask?.leaseOwner).toBe('other-worker')
    expect(h.store.get(task.id)?.state).toBe('running')
    expect(h.store.get(task.id)?.leaseOwner).toBe('other-worker')
  })

  it('does not write a cancelled review task when its model request returns', async () => {
    const h = await setup()
    await h.service.write(h.agent, { id: 'cancel-review', kind: 'fact', title: '取消', content: '取消内容' })
    enqueueMemoryReview(h.service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => {
      h.store.cancel(task.id, task.revision, 'user_cancelled')
      return emptyResponse()
    })
    await handleMemoryReviewTask({ service: h.service, store: h.store, task, signal: new AbortController().signal, request })
    expect(h.store.get(task.id)?.state).toBe('cancelled')
    expect(h.store.get(task.id)?.result).toBeNull()
  })

  it('opens an existing v5 project without losing records and queues its initial review', async () => {
    const h = await setup()
    const record = await h.service.write(h.agent, { id: 'v5-record', kind: 'fact', title: '旧版记录', content: '旧版正文' })
    const filePath = h.service.getStore(h.projectKey).filePath
    h.service.close()
    const raw = new DatabaseSync(filePath)
    raw.exec('DROP TABLE memory_maintenance_review_queue; PRAGMA user_version = 5')
    raw.close()
    const service = new MemoryService(contextFor(h.root), { home: () => h.home, now: () => h.clock.now })
    cleanups.push(() => service.close())
    const reopened = service.getStore(h.projectKey)
    expect(reopened.list().map(item => item.id)).toContain(record.id)
    expect(reopened.getMaintenanceReviewState().initialized).toBe(false)
    expect(reopened.hasPendingMaintenanceReview()).toBe(true)
    enqueueMemoryReview(service, h.store, h.projectKey)
    const task = claimReview(h.store)
    const request = vi.fn(async () => emptyResponse())
    await handleMemoryReviewTask({ service, store: h.store, task, signal: new AbortController().signal, request })
    const input = request.mock.calls[0]![1] as Record<string, unknown>
    expect((input.records as Array<{ id: string }>).map(item => item.id)).toContain(record.id)
    expect(reopened.list().map(item => item.id)).toContain(record.id)
  })
})
