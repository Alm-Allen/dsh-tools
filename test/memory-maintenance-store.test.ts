import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MEMORY_MAINTENANCE_DEFAULT_LEASE_MS,
  MEMORY_MAINTENANCE_SCHEMA_VERSION,
  MemoryMaintenanceConflictError,
  MemoryMaintenanceNotFoundError,
  MemoryMaintenanceStateError,
  MemoryMaintenanceStore,
  MemoryMaintenanceStoreError,
  memoryMaintenanceDatabasePath,
  memoryMaintenanceRetryDelayMs,
} from '../src/host/memory/maintenance-store.ts'

const tempDirs: string[] = []
const stores: MemoryMaintenanceStore[] = []
afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-maintenance-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

async function fixture(label: string = 'store') {
  const dir = await tempDir(label)
  const file = path.join(dir, 'memory-maintenance.sqlite')
  const clock = { now: 1000 }
  const store = new MemoryMaintenanceStore({ filePath: file, now: () => clock.now })
  stores.push(store)
  return { store, file, clock }
}

const key = 'a'.repeat(64)

describe('memory maintenance store', () => {
  it('uses the DSH_HOME path, sets WAL and a versioned schema', async () => {
    expect(memoryMaintenanceDatabasePath('C:\\dsh-home')).toBe(path.join('C:\\dsh-home', 'storages', 'dsh-tools-memory', 'memory-maintenance.sqlite'))
    const { store, file } = await fixture('schema')
    expect(store.migrate()).toBe(MEMORY_MAINTENANCE_SCHEMA_VERSION)
    const db = new DatabaseSync(file)
    expect(Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)).toBe(MEMORY_MAINTENANCE_SCHEMA_VERSION)
    expect(String((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toLowerCase()).toBe('wal')
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>
    expect(names.map(row => row.name)).toEqual(expect.arrayContaining(['memory_maintenance_tasks', 'memory_maintenance_questions', 'memory_discovery_candidates', 'memory_discovery_signals']))
    db.close()
  })

  it('deduplicates only active tasks by dedupeKey and keeps payload intact', async () => {
    const { store } = await fixture('dedupe')
    const first = store.enqueue({ kind: 'duplicate_review', projectKey: key, dedupeKey: 'same:key', payload: { ids: ['a'] }, maxAttempts: 3, priority: 7 })
    expect(first.created).toBe(true)
    expect(first.task).toMatchObject({ state: 'pending', attempts: 0, maxAttempts: 3, priority: 7, payload: { ids: ['a'] }, lastError: null, result: null, revision: 1, dueAt: 1000 })
    const duplicate = store.enqueue({ kind: 'duplicate_review', projectKey: key, dedupeKey: 'same:key', payload: { ids: ['b'] } })
    expect(duplicate.created).toBe(false)
    expect(duplicate.task.id).toBe(first.task.id)
    expect(duplicate.task.payload).toEqual({ ids: ['a'] })
    expect(store.list()).toHaveLength(1)
    expect(store.findActiveByDedupeKey('same:key')?.id).toBe(first.task.id)
  })

  it('claims atomically with priority, lease and attempt increment; another connection cannot claim the same task', async () => {
    const { store, file, clock } = await fixture('claim')
    const low = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'low', priority: 1 }).task
    const high = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'high', priority: 10 }).task
    const other = new MemoryMaintenanceStore({ filePath: file, now: () => clock.now })
    stores.push(other)
    const claimed = store.claimNext({ leaseOwner: 'worker-1', leaseMs: 500 })
    expect(claimed?.id).toBe(high.id)
    expect(claimed).toMatchObject({ state: 'running', attempts: 1, leaseOwner: 'worker-1', leaseUntil: 1500 })
    expect(claimed?.revision).toBe(high.revision + 1)
    const next = other.claimNext({ leaseOwner: 'worker-2' })
    expect(next?.id).toBe(low.id)
    expect(next?.attempts).toBe(1)
    expect(store.claimNext({ leaseOwner: 'worker-3' })).toBeUndefined()
    expect(MEMORY_MAINTENANCE_DEFAULT_LEASE_MS).toBe(300_000)
  })

  it('enforces expected-revision CAS and legal state transitions', async () => {
    const { store } = await fixture('cas')
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'cas' }).task
    expect(() => store.complete(task.id, task.revision, 'too early')).toThrow(MemoryMaintenanceStateError)
    const running = store.claimNext({ leaseOwner: 'worker' })!
    expect(() => store.complete(task.id, task.revision, 'stale')).toThrow(MemoryMaintenanceConflictError)
    const completed = store.complete(task.id, running.revision, { ok: true })
    expect(completed.state).toBe('completed')
    expect(completed.result).toEqual({ ok: true })
    expect(completed.revision).toBe(running.revision + 1)
    expect(() => store.complete(task.id, completed.revision)).toThrow(MemoryMaintenanceStateError)
    expect(() => store.complete('missing', 1)).toThrow(MemoryMaintenanceNotFoundError)
  })

  it('retries with exponential backoff and marks the task non-retryable after maxAttempts', async () => {
    const { store, clock } = await fixture('retry')
    expect(memoryMaintenanceRetryDelayMs(1)).toBe(30_000)
    expect(memoryMaintenanceRetryDelayMs(2)).toBe(60_000)
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'retry', maxAttempts: 2 }).task
    const first = store.claimNext({ leaseOwner: 'worker' })!
    const waiting = store.retry(first.id, first.revision, 'provider timeout')
    expect(waiting).toMatchObject({ state: 'failed', attempts: 1, retryable: true, dueAt: 31_000, lastError: 'provider timeout', leaseUntil: null, leaseOwner: null })
    expect(store.claimNext({ leaseOwner: 'worker' })).toBeUndefined()
    clock.now = 31_000
    const second = store.claimNext({ leaseOwner: 'worker' })!
    expect(second.attempts).toBe(2)
    const exhausted = store.retry(second.id, second.revision, 'still timeout')
    expect(exhausted).toMatchObject({ state: 'failed', attempts: 2, retryable: false, dueAt: null })
    expect(store.claimNext({ leaseOwner: 'worker' })).toBeUndefined()
    const fresh = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'retry' })
    expect(fresh.created).toBe(true)
    expect(fresh.task.id).not.toBe(task.id)
  })

  it('recovers expired leases without spending another attempt and respects maxAttempts', async () => {
    const { store, clock } = await fixture('lease')
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'lease', maxAttempts: 2 }).task
    const running = store.claimNext({ leaseOwner: 'worker-1', leaseMs: 500 })!
    expect(store.claimNext({ leaseOwner: 'worker-2' })).toBeUndefined()
    clock.now = 1500
    const recovered = store.recoverExpired()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({ id: task.id, state: 'failed', attempts: 1, retryable: true, leaseUntil: null, leaseOwner: null, lastError: 'lease_expired' })
    expect(store.recoverExpired()).toEqual([])
    clock.now = 31_500
    const retried = store.claimNext({ leaseOwner: 'worker-2' })!
    expect(retried.attempts).toBe(2)
    clock.now = 331_500
    const exhausted = store.recoverExpired()
    expect(exhausted[0]).toMatchObject({ state: 'failed', attempts: 2, retryable: false, dueAt: null })
    expect(store.claimNext({ leaseOwner: 'worker-3' })).toBeUndefined()
    expect(running.revision).toBeLessThan(retried.revision)
  })

  it('pauses for a persistent question, blocks only that task, and resumes after CAS answer', async () => {
    const { store } = await fixture('question')
    const task = store.enqueue({ kind: 'scope', projectKey: key, dedupeKey: 'question' }).task
    const running = store.claimNext({ leaseOwner: 'worker' })!
    const waiting = store.waitForUser(task.id, running.revision, { prompt: '这条记忆应属于哪个项目？', detail: '有两个候选', options: [{ value: 'child', label: '子项目' }] })
    expect(waiting.task.state).toBe('waiting_user')
    expect(waiting.task.leaseUntil).toBeNull()
    expect(waiting.question).toMatchObject({ taskId: task.id, projectKey: key, prompt: '这条记忆应属于哪个项目？', detail: '有两个候选', state: 'open', answer: null })
    expect(waiting.question.options).toEqual([{ value: 'child', label: '子项目' }])
    expect(store.listQuestions({ taskId: task.id })).toHaveLength(1)
    expect(() => store.answerQuestion(waiting.question.id, waiting.question.revision + 1, 'child')).toThrow(MemoryMaintenanceConflictError)

    const unrelated = store.enqueue({ kind: 'other', projectKey: key, dedupeKey: 'other' }).task
    expect(store.claimNext({ leaseOwner: 'worker' })?.id).toBe(unrelated.id)

    const answered = store.answerQuestion(waiting.question.id, waiting.question.revision, { value: 'child' })
    expect(answered.question).toMatchObject({ state: 'answered', answer: { value: 'child' }, answeredAt: 1000 })
    expect(answered.task.state).toBe('pending')
    expect(answered.task.dueAt).toBe(1000)
    expect(store.claimNext({ leaseOwner: 'worker' })?.id).toBe(task.id)
    expect(() => store.answerQuestion(waiting.question.id, answered.question.revision, 'again')).toThrow(MemoryMaintenanceStateError)
  })

  it('cancels a task, closes its open question and refuses terminal transitions', async () => {
    const { store } = await fixture('cancel')
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'cancel' }).task
    const running = store.claimNext({ leaseOwner: 'worker' })!
    const waiting = store.waitForUser(task.id, running.revision, { prompt: '继续吗？' })
    const cancelled = store.cancel(task.id, waiting.task.revision, '用户拒绝')
    expect(cancelled).toMatchObject({ state: 'cancelled', lastError: '用户拒绝', leaseUntil: null, leaseOwner: null })
    expect(store.listQuestions({ taskId: task.id })[0]?.state).toBe('cancelled')
    expect(() => store.cancel(task.id, cancelled.revision)).toThrow(MemoryMaintenanceStateError)
    expect(store.claimNext({ leaseOwner: 'worker' })).toBeUndefined()
  })

  it('persists tasks, questions, payloads and results across reopen and filters lists', async () => {
    const { store, file } = await fixture('persist')
    const task = store.enqueue({ kind: 'obsolete', projectKey: key, dedupeKey: 'persist', payload: { refs: [1, 2] } }).task
    const running = store.claimNext({ leaseOwner: 'worker' })!
    const done = store.complete(task.id, running.revision, ['ok'])
    const re = new MemoryMaintenanceStore({ filePath: file, now: () => 2000 })
    stores.push(re)
    expect(re.get(task.id)).toMatchObject({ id: task.id, state: 'completed', payload: { refs: [1, 2] }, result: ['ok'], revision: done.revision })
    expect(re.list({ state: 'completed', projectKey: key })).toHaveLength(1)
    expect(re.list({ state: ['pending', 'failed'] })).toEqual([])
    expect(re.listQuestions()).toEqual([])
    expect(re.get('no-such')).toBeUndefined()
    expect(re.listQuestions({ state: 'open' })).toEqual([])
  })

  it('validates enqueue input and missing task errors', async () => {
    const { store } = await fixture('invalid')
    expect(() => store.enqueue({ kind: '', projectKey: key, dedupeKey: 'x' })).toThrow(MemoryMaintenanceStoreError)
    expect(() => store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'x', maxAttempts: 0 })).toThrow(MemoryMaintenanceStoreError)
    expect(() => store.claimNext({ leaseOwner: ' ' })).toThrow(MemoryMaintenanceStoreError)
    expect(() => store.complete('missing', 1)).toThrow(MemoryMaintenanceNotFoundError)
  })

  it('upserts discovery candidates by project/name and resets decisions when fingerprint changes', async () => {
    const { store } = await fixture('candidate')
    const first = store.upsertDiscoveryCandidate({ projectKey: key, name: 'app', directoryIdentity: 'id-1', fingerprint: 'fp-1', evidence: { entries: ['src'] } })
    expect(first).toMatchObject({ created: true, changed: true })
    expect(first.candidate).toMatchObject({ projectKey: key, name: 'app', decision: 'pending', evaluatedAt: null, revision: 1 })
    const same = store.upsertDiscoveryCandidate({ projectKey: key, name: 'app', directoryIdentity: 'id-1', fingerprint: 'fp-1', evidence: { entries: ['src'] } })
    expect(same).toMatchObject({ created: false, changed: false })
    const decided = store.setDiscoveryCandidateDecision(first.candidate.id, first.candidate.revision, 'independent')
    expect(decided.decision).toBe('independent')
    expect(decided.evaluatedAt).toBe(1000)
    const changed = store.upsertDiscoveryCandidate({ projectKey: key, name: 'app', directoryIdentity: 'id-1', fingerprint: 'fp-2', evidence: { entries: ['src', 'docs'] } })
    expect(changed).toMatchObject({ created: false, changed: true })
    expect(changed.candidate).toMatchObject({ decision: 'pending', evaluatedAt: null })
    expect(store.listDiscoveryCandidates({ projectKey: key })).toHaveLength(1)
    expect(store.listDiscoveryCandidates({ decision: 'independent' })).toEqual([])
    expect(() => store.setDiscoveryCandidateDecision(first.candidate.id, first.candidate.revision, 'ordinary')).toThrow(MemoryMaintenanceConflictError)
  })

  it('coalesces discovery signals by candidate/kind/path and can consume them', async () => {
    const { store, clock } = await fixture('signal')
    const first = store.recordDiscoverySignal({ projectKey: key, candidateName: 'app', kind: 'file_write', path: 'src/a.ts' })
    expect(first.count).toBe(1)
    clock.now = 1100
    const second = store.recordDiscoverySignal({ projectKey: key, candidateName: 'app', kind: 'file_write', path: 'src/a.ts', count: 2 })
    expect(second).toMatchObject({ id: first.id, count: 3, firstSeenAt: 1000, lastSeenAt: 1100 })
    store.recordDiscoverySignal({ projectKey: key, candidateName: 'docs', kind: 'workdir' })
    expect(store.listDiscoverySignals({ projectKey: key, unconsumedOnly: true })).toHaveLength(2)
    expect(store.consumeDiscoverySignals(key, 'app')).toBe(1)
    expect(store.listDiscoverySignals({ projectKey: key, unconsumedOnly: true })).toHaveLength(1)
    expect(store.listDiscoverySignals({ projectKey: key })).toHaveLength(2)
  })
})

  it('leaves an unexpired lease to its owner and recovers it only after expiry', async () => {
    const { store, clock } = await fixture('restart-lease')
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'restart-lease' }).task
    const running = store.claimNext({ leaseOwner: 'old-worker', leaseMs: 60_000 })!
    expect(running).toMatchObject({ state: 'running', leaseUntil: 61_000, leaseOwner: 'old-worker', attempts: 1 })
    clock.now = 1001
    expect(store.recoverExpired()).toEqual([])
    expect(store.get(task.id)).toMatchObject({ state: 'running', leaseUntil: 61_000, leaseOwner: 'old-worker', attempts: 1 })
    clock.now = 61_000
    const recovered = store.recoverExpired()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]).toMatchObject({ id: task.id, state: 'failed', retryable: true, dueAt: 91_000, leaseUntil: null, leaseOwner: null, lastError: 'lease_expired', attempts: 1 })
    expect(store.nextWakeAt()).toBe(91_000)
    clock.now = 91_000
    expect(store.claimNext({ leaseOwner: 'new-worker', leaseMs: 60_000 })?.id).toBe(task.id)
  })

  it('reports the next persisted wake time across pending and leased tasks', async () => {
    const { store, clock } = await fixture('next-wake')
    expect(store.nextWakeAt()).toBeNull()
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'next-wake', dueAt: 5_000 }).task
    expect(store.nextWakeAt()).toBe(5_000)
    clock.now = 5_000
    store.claimNext({ leaseOwner: 'worker', leaseMs: 100 })
    expect(store.nextWakeAt()).toBe(5_100)
    store.complete(task.id, store.get(task.id)!.revision)
    expect(store.nextWakeAt()).toBeNull()
  })

  it('releases only the named owner leases when work is disabled or unloaded', async () => {
    const { store, clock } = await fixture('release')
    const task = store.enqueue({ kind: 'a', projectKey: key, dedupeKey: 'release' }).task
    store.claimNext({ leaseOwner: 'owner-a', leaseMs: 500 })
    expect(store.releaseLeases('owner-b', 'worker_disabled')).toBe(0)
    expect(store.get(task.id)?.state).toBe('running')
    clock.now = 1200
    expect(store.releaseLeases('owner-a', 'worker_disabled')).toBe(1)
    expect(store.get(task.id)).toMatchObject({ state: 'pending', dueAt: 1200, leaseUntil: null, leaseOwner: null, lastError: 'worker_disabled', attempts: 1 })
    expect(store.claimNext({ leaseOwner: 'owner-a' })?.attempts).toBe(2)
  })

  it('makes an identical answer retry idempotent while rejecting a different answer', async () => {
    const { store } = await fixture('answer-retry')
    const task = store.enqueue({ kind: 'scope', projectKey: key, dedupeKey: 'answer-retry' }).task
    const running = store.claimNext({ leaseOwner: 'worker' })!
    const waiting = store.waitForUser(task.id, running.revision, { prompt: '这条记忆属于哪个项目？', options: [{ label: '子项目', value: 'child' }] })
    const first = store.answerQuestion(waiting.question.id, waiting.question.revision, { choice: 'child' })
    expect(first.question).toMatchObject({ state: 'answered', revision: 2 })
    const retry = store.answerQuestion(waiting.question.id, waiting.question.revision, { choice: 'child' })
    expect(retry.question).toMatchObject({ state: 'answered', revision: 2, answeredAt: 1000 })
    expect(retry.task).toMatchObject({ state: 'pending', revision: first.task.revision })
    expect(() => store.answerQuestion(waiting.question.id, waiting.question.revision, { choice: 'other' })).toThrow(MemoryMaintenanceConflictError)
    expect(store.getQuestion(waiting.question.id)?.answer).toEqual({ choice: 'child' })
  })
