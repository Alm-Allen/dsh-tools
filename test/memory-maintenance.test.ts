import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryMaintenanceStore } from '../src/host/memory/maintenance-store.ts'
import { listMemoryMaintenanceQuestions } from '../src/host/memory/maintenance-routes.ts'
import {
  MEMORY_MAINTENANCE_DISCOVERY_KIND,
  MEMORY_MAINTENANCE_DISCOVERY_PROMPT,
  MEMORY_MAINTENANCE_READ_THRESHOLD,
  MEMORY_MAINTENANCE_REVIEW_KIND,
  MemoryMaintenanceWorker,
  installMemoryMaintenance,
  memoryMaintenanceErrorCode,
  parseMemoryMaintenanceClassification,
} from '../src/host/memory/memory-maintenance.ts'
import { MemoryService } from '../src/host/memory/service.ts'

const tempDirs: string[] = []
const cleanups: Array<() => void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-memory-maintenance-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

interface SetupOptions {
  output?: string
  model?: () => { provider: string; model: string; reasoningEffort?: string } | undefined
  enabled?: () => boolean
  inCatalog?: boolean
  streamThrows?: Error
}

function successfulResponse(text: string) {
  return async function* () {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const classification = JSON.stringify({ verdict: 'independent', confidence: 'high', reason: '独立目录' })
const lowConfidenceClassification = JSON.stringify({ verdict: 'independent', confidence: 'low', reason: '独立目录' })

async function setup(options: SetupOptions = {}) {
  const home = await tempDir('home')
  const root = await tempDir('root')
  await fs.mkdir(path.join(root, 'docs', 'src'), { recursive: true })
  await fs.writeFile(path.join(root, 'docs', 'src', 'README.md'), 'PRIVATE-FILE-CONTENT', 'utf8')
  await fs.mkdir(path.join(root, 'notes'), { recursive: true })
  const clock = { now: 1_000_000 }
  const stream = vi.fn((_request: unknown) => options.streamThrows === undefined
    ? successfulResponse(options.output ?? classification)()
    : (async function* () { throw options.streamThrows })())
  const isModelInCatalog = vi.fn(async () => options.inCatalog ?? true)
  const resolveModelInfo = vi.fn(async () => ({ reasoning: { efforts: [{ id: 'high' }, { id: 'low' }] } }))
  const workingDirectory = { get: (session: { header?: { cwd?: string } } | undefined) => session?.header?.cwd }
  const warn = vi.fn()
  const ctx = {
    get: (name: string) => name === 'workingDirectory' ? workingDirectory : undefined,
    llm: { stream, isModelInCatalog, resolveModelInfo },
    logger: { warn },
  } as never
  const service = new MemoryService(ctx, { home: () => home })
  const agent = {
    id: 'main-session',
    session: { id: 'main-session', header: { cwd: root, agentPreset: 'standard' }, transcript: 'PRIVATE-TRANSCRIPT' },
    options: {},
  }
  const context = await service.ensureProjectContext(agent)
  const store = new MemoryMaintenanceStore({ home: () => home, now: () => clock.now })
  const worker = new MemoryMaintenanceWorker(ctx, service, {
    enabled: options.enabled ?? (() => true),
    model: options.model ?? (() => ({ provider: 'maintenance-provider', model: 'maintenance-model' })),
    timeoutMs: 5_000,
    leaseMs: 10_000,
    now: () => clock.now,
    home: () => home,
  }, store)
  cleanups.push(() => worker.dispose())
  cleanups.push(() => service.close())
  return { home, root, clock, ctx, service, agent, context, store, worker, stream, isModelInCatalog, resolveModelInfo, warn }
}

describe('parseMemoryMaintenanceClassification', () => {
  it('accepts a strict classification in plain JSON and a code fence', () => {
    const expected = { verdict: 'independent', confidence: 'high', reason: '独立目录' } as const
    expect(parseMemoryMaintenanceClassification(JSON.stringify(expected))).toEqual(expected)
    expect(parseMemoryMaintenanceClassification('```json\n' + JSON.stringify(expected) + '\n```')).toEqual(expected)
    expect(parseMemoryMaintenanceClassification('```\n' + JSON.stringify(expected) + '\n```')).toEqual(expected)
    expect(parseMemoryMaintenanceClassification(JSON.stringify({ ...expected, reason: '  独立目录  ' }))).toEqual(expected)
  })

  it('rejects malformed, missing, extra, wrong-type and overlong values', () => {
    const valid = { verdict: 'independent', confidence: 'high', reason: '独立目录' }
    const values = [
      '',
      'not json',
      '[]',
      JSON.stringify({ verdict: 'independent', confidence: 'high' }),
      JSON.stringify({ ...valid, verdict: 'maybe' }),
      JSON.stringify({ ...valid, confidence: 'medium' }),
      JSON.stringify({ ...valid, reason: '   ' }),
      JSON.stringify({ ...valid, extra: true }),
      JSON.stringify({ ...valid, reason: 'x'.repeat(301) }),
    ]
    for (const value of values) expect(parseMemoryMaintenanceClassification(value)).toBeUndefined()
    expect(parseMemoryMaintenanceClassification(JSON.stringify({ ...valid, reason: 'x'.repeat(300) }))).toBeDefined()
  })
})

describe('MemoryMaintenanceWorker restart, scheduler and lifecycle', () => {
  it('keeps another live instance lease and waits for its expiry', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    h.stream.mockImplementationOnce(async function* () {
      await gate
      yield { type: 'text-delta', index: 0, text: lowConfidenceClassification }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const first = h.worker.drain()
    await vi.waitFor(() => { expect(h.stream).toHaveBeenCalledTimes(1) })
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    expect(task).toMatchObject({ state: 'running', attempts: 1 })
    const secondStore = new MemoryMaintenanceStore({ filePath: h.store.filePath, now: () => h.clock.now })
    const second = new MemoryMaintenanceWorker(h.ctx, h.service, {
      enabled: () => true, model: () => ({ provider: 'maintenance-provider', model: 'maintenance-model' }),
      timeoutMs: 5_000, leaseMs: 10_000, now: () => h.clock.now, home: () => h.home,
    }, secondStore)
    try {
      second.start()
      expect(h.store.get(task.id)).toMatchObject({ state: 'running', leaseOwner: task.leaseOwner, leaseUntil: task.leaseUntil })
      await second.drain()
      expect(h.store.get(task.id)?.state).toBe('running')
      h.clock.now = task.leaseUntil!
      await second.drain()
      const expired = h.store.get(task.id)!
      expect(expired).toMatchObject({ state: 'failed', attempts: 1, retryable: true, lastError: 'lease_expired', leaseOwner: null, leaseUntil: null })
      expect(expired.dueAt).toBe(task.leaseUntil! + 30_000)
      h.clock.now = expired.dueAt!
      await second.drain()
      expect(h.store.get(task.id)?.state).toBe('waiting_user')
    } finally {
      release()
      await first
      second.dispose()
    }
  })

  it('releases its own live lease immediately on dispose', async () => {
    const h = await setup()
    let reached!: () => void
    const reachedPromise = new Promise<void>(resolve => { reached = resolve })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    h.stream.mockImplementationOnce(async function* () {
      reached()
      await gate
      yield { type: 'text-delta', index: 0, text: classification }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const running = h.worker.drain()
    await reachedPromise
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    expect(task).toMatchObject({ state: 'running', attempts: 1 })
    h.worker.dispose()
    const reopened = new MemoryMaintenanceStore({ filePath: h.store.filePath, now: () => h.clock.now })
    try {
      expect(reopened.get(task.id)).toMatchObject({ state: 'pending', attempts: 1, leaseOwner: null, leaseUntil: null, lastError: 'worker_disposed' })
    } finally {
      reopened.close()
    }
    release()
    await running
    expect(h.worker.peekStore()).toBeUndefined()
  })

  it('does not submit or reopen its store when disposed while a registration snapshot is pending', async () => {
    const h = await setup()
    let reached!: () => void
    const reachedPromise = new Promise<void>(resolve => { reached = resolve })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const originalSnapshot = h.service.snapshotProjectRegistration.bind(h.service)
    let blocked = false
    h.service.snapshotProjectRegistration = async (agentInput, projects) => {
      if (!blocked) {
        blocked = true
        reached()
        await gate
      }
      return originalSnapshot(agentInput, projects)
    }
    const register = vi.spyOn(h.service, 'registerProjects')
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const running = h.worker.drain()
    await reachedPromise
    h.worker.dispose()
    release()
    await running
    expect(register).not.toHaveBeenCalled()
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
    expect(h.worker.peekStore()).toBeUndefined()
  })

  it('preempts an existing long due timer when new work arrives', async () => {
    const h = await setup()
    vi.useFakeTimers()
    try {
      const far = h.store.enqueue({
        kind: 'unknown-work', projectKey: h.context.projectKey, dedupeKey: 'far', dueAt: h.clock.now + 60_000,
      }).task
      await h.worker.drain()
      expect(h.store.get(far.id)?.state).toBe('pending')
      const near = h.store.enqueue({ kind: 'unknown-work', projectKey: h.context.projectKey, dedupeKey: 'near', dueAt: h.clock.now }).task
      h.worker.wake()
      await vi.advanceTimersByTimeAsync(1)
      await h.worker.drain()
      expect(h.store.get(near.id)?.state).toBe('completed')
      expect(h.store.get(far.id)?.state).toBe('pending')
    } finally {
      h.worker.dispose()
      vi.useRealTimers()
    }
  })

  it('does not lose a wake or a second drain while a task is already in flight', async () => {
    const h = await setup()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    h.stream.mockImplementationOnce(async function* () {
      await gate
      yield { type: 'text-delta', index: 0, text: classification }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const first = h.worker.drain()
    await vi.waitFor(() => { expect(h.stream).toHaveBeenCalledTimes(1) })
    const extra = h.store.enqueue({ kind: 'unknown-work', projectKey: h.context.projectKey, dedupeKey: 'extra', dueAt: h.clock.now }).task
    const second = h.worker.drain()
    h.worker.wake()
    release()
    await Promise.all([first, second])
    expect(h.store.get(extra.id)?.state).toBe('completed')
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]?.state).toBe('completed')
  })

  it('cancels an in-flight model request when disabled and puts its task back to pending', async () => {
    let enabled = true
    const h = await setup({ enabled: () => enabled })
    h.worker.start()
    let reach!: () => void
    const reached = new Promise<void>(resolve => { reach = resolve })
    h.stream.mockImplementationOnce(async function* (request: { signal: AbortSignal }) {
      reach()
      await new Promise<void>((_, reject) => {
        request.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const running = h.worker.drain()
    await reached
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]?.state).toBe('running')
    enabled = false
    h.worker.refresh()
    await running
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: 'worker_disabled' })
    expect(h.stream).toHaveBeenCalledTimes(1)
  })

  it('restores a pending project review at startup and dispatches it through the maintenance model callback', async () => {
    const h = await setup({ output: JSON.stringify({ actions: [] }) })
    await h.service.write(h.agent, { kind: 'note', title: 'Review me', summary: 'Review me', content: 'hello memory body', tags: [] })
    const stop = h.service.onMaintenanceChange(projectKey => h.worker.notifyServiceChange(projectKey))
    try { h.worker.start() } finally { stop() }
    const tasks = h.store.list({ kind: MEMORY_MAINTENANCE_REVIEW_KIND })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ state: 'pending', payload: { projectKey: h.context.projectKey } })
    expect(h.worker.hasMaintenanceActivity()).toBe(true)
    await h.worker.drain()
    expect(h.worker.hasMaintenanceActivity()).toBe(false)
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(h.stream.mock.calls[0]![0]).toMatchObject({ purpose: 'memory-maintenance' })
    expect(JSON.stringify(h.stream.mock.calls[0]![0])).toContain('hello memory body')
    expect(h.store.get(tasks[0]!.id)).toMatchObject({ state: 'completed', result: { reviewed: 1 } })
  })

  it('requeues an upgrade review after a model-unavailable failure once the model route becomes available', async () => {
    let model: { provider: string; model: string } | undefined
    const h = await setup({ output: JSON.stringify({ actions: [] }), model: () => model })
    await h.service.write(h.agent, { kind: 'note', title: '待复核', summary: '', content: '需要复核的记忆', tags: [] })
    const raw = new DatabaseSync(h.context.store.filePath)
    raw.prepare('INSERT INTO memory_upgrade_maintenance(id, pending) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET pending = 1').run()
    raw.close()
    h.context.store.requestMaintenanceFullReview()
    h.worker.start()
    await h.worker.drain()
    const first = h.store.list({ kind: MEMORY_MAINTENANCE_REVIEW_KIND })[0]!
    expect(first).toMatchObject({ state: 'failed', retryable: false, lastError: 'model_unavailable' })
    expect(h.context.store.hasPendingUpgradeMaintenance()).toBe(true)
    expect(h.worker.hasMaintenanceActivity()).toBe(false)

    model = { provider: 'maintenance-provider', model: 'maintenance-model' }
    h.worker.refresh()
    expect(h.worker.hasMaintenanceActivity()).toBe(true)
    const requeued = h.store.list({ kind: MEMORY_MAINTENANCE_REVIEW_KIND })
    expect(requeued).toHaveLength(2)
    expect(requeued[1]).toMatchObject({ state: 'pending' })
    await h.worker.drain()
    expect(h.context.store.hasPendingUpgradeMaintenance()).toBe(false)
    expect(h.worker.hasMaintenanceActivity()).toBe(false)
  })

  it('dispatches an answered review without consulting the model route', async () => {
    const h = await setup({ model: () => undefined })
    const task = h.store.enqueue({
      kind: MEMORY_MAINTENANCE_REVIEW_KIND, projectKey: h.context.projectKey, dedupeKey: 'review-answered', payload: { projectKey: h.context.projectKey },
    }).task
    const claimed = h.store.claimNext({ leaseOwner: 'seed', leaseMs: 1_000 })!
    const waiting = h.store.waitForUser(task.id, claimed.revision, { prompt: '保留原样吗？' })
    h.store.answerQuestion(waiting.question.id, waiting.question.revision, { choice: 'keep' })

    await h.worker.drain()

    expect(h.store.get(task.id)).toMatchObject({ state: 'completed', result: { choice: 'keep' } })
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.isModelInCatalog).not.toHaveBeenCalled()
  })

  it('only lets failTask update the original claimed revision from its own owner', async () => {
    const h = await setup()
    const internal = h.worker as unknown as { owner: string; failTask(task: unknown, error: unknown): void }
    const owned = h.store.enqueue({ kind: 'unknown-work', projectKey: h.context.projectKey, dedupeKey: 'fail-own', maxAttempts: 1 }).task
    const claimed = h.store.claimNext({ leaseOwner: internal.owner, leaseMs: 10_000 })!
    internal.failTask(claimed, new Error('secret provider text'))
    expect(h.store.get(owned.id)).toMatchObject({ state: 'failed', retryable: false, lastError: 'maintenance_error' })

    const stale = h.store.enqueue({ kind: 'unknown-work', projectKey: h.context.projectKey, dedupeKey: 'fail-stale' }).task
    const original = h.store.claimNext({ leaseOwner: internal.owner, leaseMs: 10_000 })!
    h.clock.now += 10_000
    h.store.recoverExpired()
    h.clock.now = h.store.get(stale.id)!.dueAt!
    const current = h.store.claimNext({ leaseOwner: 'other-worker' })!
    internal.failTask(original, new Error('late'))
    expect(h.store.get(stale.id)).toMatchObject({ state: 'running', leaseOwner: 'other-worker', revision: current.revision })
  })

  it('maps thrown error text to a fixed code for logs and task state', () => {
    expect(memoryMaintenanceErrorCode(new Error('secret token from provider'))).toBe('maintenance_error')
    const aborted = new Error('secret')
    aborted.name = 'AbortError'
    expect(memoryMaintenanceErrorCode(aborted)).toBe('aborted')
  })
})

describe('MemoryMaintenanceWorker stale candidate replacement', () => {
  it('cancels the old task and open question when a same-name directory is replaced', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    const oldTask = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    const oldQuestion = h.store.listQuestions({ taskId: oldTask.id })[0]!
    expect(oldTask.state).toBe('waiting_user')
    expect(oldQuestion.state).toBe('open')

    await fs.rm(path.join(h.root, 'docs'), { recursive: true, force: true })
    await fs.mkdir(path.join(h.root, 'docs'), { recursive: true })
    await fs.writeFile(path.join(h.root, 'docs', 'new.txt'), 'new directory', 'utf8')
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'new.txt'))

    expect(h.store.get(oldTask.id)?.state).toBe('cancelled')
    expect(h.store.getQuestion(oldQuestion.id)?.state).toBe('cancelled')
    const active = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND }).filter(task => task.id !== oldTask.id)
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ state: 'pending' })
    const cancelledQuestion = h.store.getQuestion(oldQuestion.id)!
    expect(() => h.store.answerQuestion(cancelledQuestion.id, cancelledQuestion.revision, { choice: 'register' })).toThrow('不是待回答状态')

    await h.worker.drain()
    const newQuestion = h.store.listQuestions({ taskId: active[0]!.id, state: 'open' })[0]!
    expect(newQuestion.id).not.toBe(oldQuestion.id)
    await h.store.answerQuestion(newQuestion.id, newQuestion.revision, { choice: 'register' })
    await h.worker.drain()
    expect(h.store.get(active[0]!.id)).toMatchObject({ state: 'completed', result: { decision: 'registered' } })
  })

  it('rejects an answered candidate after a same-name directory replacement without another signal', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    const question = h.store.listQuestions({ taskId: task.id })[0]!
    expect(task.state).toBe('waiting_user')

    await fs.rm(path.join(h.root, 'docs'), { recursive: true, force: true })
    await fs.mkdir(path.join(h.root, 'docs'), { recursive: true })
    await fs.writeFile(path.join(h.root, 'docs', 'new.txt'), 'same name new directory', 'utf8')
    await h.store.answerQuestion(question.id, question.revision, { choice: 'register' })
    await h.worker.drain()

    expect(h.store.get(task.id)).toMatchObject({ state: 'completed', result: { decision: 'stale' } })
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]?.decision).not.toBe('registered')
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
  })

  it('rejects auto registration when the candidate changes while the model request is running', async () => {
    const h = await setup()
    h.stream.mockImplementationOnce(async function* () {
      await fs.rm(path.join(h.root, 'docs'), { recursive: true, force: true })
      await fs.mkdir(path.join(h.root, 'docs'), { recursive: true })
      await fs.writeFile(path.join(h.root, 'docs', 'new.txt'), 'same name new directory', 'utf8')
      yield { type: 'text-delta', index: 0, text: classification }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()

    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({ state: 'completed', result: { decision: 'stale' } })
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
  })

  it('does not ask again for an already registered directory after its contents change', async () => {
    const h = await setup()
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]?.decision).toBe('registered')

    await fs.writeFile(path.join(h.root, 'docs', 'another.txt'), 'changed after registration', 'utf8')
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'another.txt'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1)
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]?.decision).toBe('registered')
  })

  it('rejects an answered candidate when the parent root identity is missing', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    const question = h.store.listQuestions({ taskId: task.id })[0]!
    await fs.rm(path.join(h.root, '.dsh', 'memory-id'))

    await h.store.answerQuestion(question.id, question.revision, { choice: 'register' })
    await h.worker.drain()

    expect(h.store.get(task.id)).toMatchObject({ state: 'completed', result: { decision: 'stale' } })
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
  })

})

describe('MemoryMaintenanceWorker installation hooks', () => {
  it('wires the RC.1 tool-result hook without awaiting background work', async () => {
    const h = await setup()
    const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>()
    Object.assign(h.ctx as object, {
      on: (name: string, listener: (...args: unknown[]) => unknown) => {
        const entries = listeners.get(name) ?? []
        entries.push(listener)
        listeners.set(name, entries)
        return () => { listeners.set(name, entries.filter(item => item !== listener)) }
      },
      webServer: { register: () => () => undefined },
    })
    const stop = installMemoryMaintenance(h.ctx, h.service, {
      enabled: () => true, model: () => ({ provider: 'maintenance-provider', model: 'maintenance-model' }),
      timeoutMs: 5_000, leaseMs: 10_000, now: () => h.clock.now, home: () => h.home,
    })
    try {
      expect(listeners.get('tools/result')).toHaveLength(1)
      expect(listeners.get('session/event')).toHaveLength(1)
      const listener = listeners.get('tools/result')![0]!
      const returned = listener(
        { name: 'write', arguments: { file_path: path.join(h.root, 'docs', 'src', 'README.md') }, agent: h.agent, signal: new AbortController().signal },
        { isError: false },
      )
      expect(returned).toBeUndefined()
      await vi.waitFor(() => { expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1) })
      await vi.waitFor(() => { expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]?.state).toBe('completed') })
    } finally {
      stop()
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  })
})

describe('MemoryMaintenanceWorker file touch signals', () => {
  it('treats reads as weak signals: two reads do not queue, the third queues discovery', async () => {
    const h = await setup()
    const file = path.join(h.root, 'docs', 'src', 'README.md')
    expect(MEMORY_MAINTENANCE_READ_THRESHOLD).toBe(3)
    await h.worker.recordFileTouch(h.agent, 'read', file)
    await h.worker.recordFileTouch(h.agent, 'read', file)
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(0)
    expect(h.store.listDiscoverySignals({ projectKey: h.context.projectKey, candidateName: 'docs', unconsumedOnly: true })[0]?.count).toBe(2)
    await h.worker.recordFileTouch(h.agent, 'read', file)
    const tasks = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ state: 'pending', projectKey: h.context.projectKey, attempts: 0 })
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]).toMatchObject({ name: 'docs', decision: 'pending' })
    expect(h.store.listDiscoverySignals({ projectKey: h.context.projectKey, candidateName: 'docs', unconsumedOnly: true })).toHaveLength(0)
    h.worker.dispose()
  })

  it('queues immediately on a strong write signal without needing three reads', async () => {
    const h = await setup()
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1)
    h.worker.dispose()
  })

  it('does not record signals for a subagent or a skipped directory', async () => {
    const h = await setup()
    const subagent = { ...h.agent, session: { ...h.agent.session, header: { ...h.agent.session.header, origin: 'subagent' } } }
    const chat = { ...h.agent, session: { ...h.agent.session, header: { ...h.agent.session.header, agentPreset: 'chat' } } }
    await h.worker.recordFileTouch(subagent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.recordFileTouch(chat, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'node_modules', 'pkg', 'index.js'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(0)
    h.worker.dispose()
  })

  it('only records file touches within a subdirectory of the current working directory', async () => {
    const h = await setup()
    const cwd = path.join(h.root, 'docs')
    h.agent.session.header.cwd = cwd
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'notes', 'file.txt'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(0)
    await h.worker.recordFileTouch(h.agent, 'write', path.join(cwd, 'src', 'README.md'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1)
    h.worker.dispose()
  })

  it('records a workspace directory move into a direct subdirectory as a strong signal', async () => {
    const h = await setup()
    await h.worker.recordWorkingDirectory(h.agent.session, path.join(h.root, 'docs'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1)
    h.worker.dispose()
  })

  it('does not record a workspace directory move below the first-level subdirectory', async () => {
    const h = await setup()
    await h.worker.recordWorkingDirectory(h.agent.session, path.join(h.root, 'docs', 'src'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(0)
    h.worker.dispose()
  })
})

describe('MemoryMaintenanceWorker drain', () => {
  it('calls the isolated memory-maintenance model and auto-registers an independent high-confidence candidate', async () => {
    const h = await setup()
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    expect(h.worker.hasSubprojectMaintenanceActivity()).toBe(true)
    await h.worker.drain()
    expect(h.worker.hasSubprojectMaintenanceActivity()).toBe(false)
    expect(h.stream).toHaveBeenCalledTimes(1)
    const request = h.stream.mock.calls[0]![0] as {
      provider: string; model: string; purpose: string; tools: unknown[]; system: string; maxTokens: number
      messages: Array<{ role: string; content: Array<{ text: string }> }>
    }
    expect(request).toMatchObject({
      provider: 'maintenance-provider', model: 'maintenance-model', purpose: 'memory-maintenance',
      tools: [], system: MEMORY_MAINTENANCE_DISCOVERY_PROMPT, maxTokens: 400,
    })
    expect(request.messages).toHaveLength(1)
    expect(request.messages[0]!.role).toBe('user')
    expect(request.messages[0]!.content[0]!.text).toContain('docs')
    expect(JSON.stringify(request)).not.toContain('PRIVATE-TRANSCRIPT')
    expect(JSON.stringify(request)).not.toContain('PRIVATE-FILE-CONTENT')
    expect(JSON.stringify(request)).not.toContain('main-session')
    expect(request).not.toHaveProperty('sessionId')
    expect(h.isModelInCatalog).toHaveBeenCalledWith('maintenance-provider', 'maintenance-model')
    const tasks = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ state: 'completed', attempts: 1, lastError: null, result: { decision: 'registered' } })
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]).toMatchObject({ name: 'docs', decision: 'registered' })
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).resolves.toBeTruthy()
    expect((await h.service.findContext(h.agent, 'docs'))?.project).toBe('docs')
  })

  it('低把握的独立候选先留下持久问题，用户回答后登记', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    expect(task).toMatchObject({ state: 'waiting_user', attempts: 1, leaseUntil: null, leaseOwner: null })
    const question = h.store.listQuestions({ taskId: task.id })[0]!
    expect(question).toMatchObject({ state: 'open', answer: null, prompt: '是否为“docs”单独保存项目记忆？', detail: '独立目录' })
    expect(question.options).toEqual([
      { label: '登记为独立项目', value: 'register' },
      { label: '保留原位置', value: 'keep' },
      { label: '暂缓处理', value: 'defer' },
    ])
    const reopened = new MemoryMaintenanceStore({ filePath: h.store.filePath })
    try { expect(reopened.listQuestions({ taskId: task.id })[0]?.state).toBe('open') } finally { reopened.close() }
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
    const answered = h.store.answerQuestion(question.id, question.revision, { choice: 'register' })
    expect(answered.task.state).toBe('pending')
    await h.worker.drain()
    expect(h.store.get(task.id)).toMatchObject({ state: 'completed', result: { decision: 'registered' } })
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).resolves.toBeTruthy()
  })

  it('从其他入口登记后不再提示原来的目录问题，查看通知不会提交答案', async () => {
    const h = await setup({ output: lowConfidenceClassification })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
    const [question] = await listMemoryMaintenanceQuestions(h.service, h.store)
    expect(question?.directoryName).toBe('docs')
    await h.service.registerProjects(h.agent, ['docs'])
    expect(await listMemoryMaintenanceQuestions(h.service, h.store)).toEqual([])
    expect(h.store.getQuestion(question!.id)).toMatchObject({ state: 'open', answer: null })
  })

  it('records invalid model output as a retryable failure without throwing', async () => {
    const h = await setup({ output: 'not json' })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await expect(h.worker.drain()).resolves.toBeUndefined()
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({
      state: 'failed', attempts: 1, retryable: true, lastError: 'invalid_output',
    })
    expect(h.store.listDiscoveryCandidates({ projectKey: h.context.projectKey })[0]?.decision).toBe('pending')
  })

  it('fails closed without a model route and does not call the model', async () => {
    const h = await setup({ model: () => undefined })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await expect(h.worker.drain()).resolves.toBeUndefined()
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({
      state: 'failed', attempts: 1, retryable: false, lastError: 'model_unavailable',
    })
  })

  it('records a thrown model request as a retryable failure without throwing', async () => {
    const h = await setup({ streamThrows: new Error('provider exploded SECRET-TOKEN-123') })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await expect(h.worker.drain()).resolves.toBeUndefined()
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({
      state: 'failed', attempts: 1, retryable: true, lastError: 'maintenance_error',
    })
    expect(JSON.stringify(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0])).not.toContain('SECRET-TOKEN-123')
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain('SECRET-TOKEN-123')
  })

  it('does not claim or call the model after dispose', async () => {
    const h = await setup()
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    const task = h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]!
    h.worker.dispose()
    await expect(h.worker.drain()).resolves.toBeUndefined()
    h.worker.wake()
    expect(h.stream).not.toHaveBeenCalled()
    const reopened = new MemoryMaintenanceStore({ filePath: h.store.filePath })
    try { expect(reopened.get(task.id)?.state).toBe('pending') } finally { reopened.close() }
  })
})
