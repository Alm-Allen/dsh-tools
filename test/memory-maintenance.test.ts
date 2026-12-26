import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryMaintenanceStore } from '../src/host/memory/maintenance-store.ts'
import {
  MEMORY_MAINTENANCE_DISCOVERY_KIND,
  MEMORY_MAINTENANCE_DISCOVERY_PROMPT,
  MEMORY_MAINTENANCE_READ_THRESHOLD,
  MemoryMaintenanceWorker,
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
  policy?: () => 'ask' | 'auto' | 'disabled' | undefined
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
  const ctx = {
    get: (name: string) => name === 'workingDirectory' ? workingDirectory : undefined,
    llm: { stream, isModelInCatalog, resolveModelInfo },
    logger: { warn: vi.fn() },
  } as never
  const service = new MemoryService(ctx, { home: () => home })
  const agent = {
    id: 'main-session',
    session: { id: 'main-session', header: { cwd: root }, transcript: 'PRIVATE-TRANSCRIPT' },
    options: {},
  }
  const context = await service.ensureProjectContext(agent)
  const store = new MemoryMaintenanceStore({ home: () => home, now: () => clock.now })
  const worker = new MemoryMaintenanceWorker(ctx, service, {
    enabled: options.enabled ?? (() => true),
    model: options.model ?? (() => ({ provider: 'maintenance-provider', model: 'maintenance-model' })),
    policy: options.policy ?? (() => 'ask'),
    timeoutMs: 5_000,
    leaseMs: 10_000,
    now: () => clock.now,
    home: () => home,
  }, store)
  cleanups.push(() => worker.dispose())
  cleanups.push(() => service.close())
  return { home, root, clock, ctx, service, agent, context, store, worker, stream, isModelInCatalog, resolveModelInfo }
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
    await h.worker.recordFileTouch(subagent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'node_modules', 'pkg', 'index.js'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(0)
    h.worker.dispose()
  })

  it('records a workspace directory move into a direct subdirectory as a strong signal', async () => {
    const h = await setup()
    await h.worker.recordWorkingDirectory(h.agent.session, path.join(h.root, 'docs'))
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })).toHaveLength(1)
    h.worker.dispose()
  })
})

describe('MemoryMaintenanceWorker drain', () => {
  it('calls the isolated memory-maintenance model and auto-registers an independent high-confidence candidate', async () => {
    const h = await setup({ policy: () => 'auto' })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await h.worker.drain()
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

  it('waits for a persistent question under the ask policy, then registers after an answer', async () => {
    const h = await setup({ policy: () => 'ask' })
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
    const h = await setup({ streamThrows: new Error('provider exploded') })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await expect(h.worker.drain()).resolves.toBeUndefined()
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({
      state: 'failed', attempts: 1, retryable: true, lastError: 'provider exploded',
    })
  })

  it('does not call the model or register when the registration policy is disabled', async () => {
    const h = await setup({ policy: () => 'disabled' })
    await h.worker.recordFileTouch(h.agent, 'write', path.join(h.root, 'docs', 'src', 'README.md'))
    await expect(h.worker.drain()).resolves.toBeUndefined()
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.store.list({ kind: MEMORY_MAINTENANCE_DISCOVERY_KIND })[0]).toMatchObject({
      state: 'completed', result: { decision: 'disabled' },
    })
    await expect(fs.stat(path.join(h.root, 'docs', '.dsh', 'memory-id'))).rejects.toThrow()
  })

  it('does not claim or call the model after dispose', async () => {
    const h = await setup({ policy: () => 'auto' })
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
