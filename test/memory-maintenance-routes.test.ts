import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryMaintenanceStore } from '../src/host/memory/maintenance-store.ts'
import { registerMemoryMaintenanceRoute } from '../src/host/memory/maintenance-routes.ts'
import type { MemoryService } from '../src/host/memory/service.ts'
import { MEMORY_MAINTENANCE_PATH } from '../src/shared/memory-maintenance.ts'

const tempDirs: string[] = []
const stores: MemoryMaintenanceStore[] = []

afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

const projectKey = 'a'.repeat(64)

interface RouteFixture {
  readonly store: MemoryMaintenanceStore
  readonly taskId: string
  readonly questionId: string
  readonly onAnswered: ReturnType<typeof vi.fn>
  readonly handle: (request: unknown, response: unknown) => Promise<void>
}

async function createRouteFixture(options: { readonly maintaining?: () => boolean; readonly subprojectMaintaining?: () => boolean } = {}): Promise<RouteFixture> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-maintenance-route-'))
  tempDirs.push(dir)
  const store = new MemoryMaintenanceStore({ filePath: path.join(dir, 'maintenance.sqlite'), now: () => 1000 })
  stores.push(store)
  const task = store.enqueue({ kind: 'scope', projectKey, dedupeKey: 'route-question' }).task
  const running = store.claimNext({ leaseOwner: 'worker' })!
  const waiting = store.waitForUser(task.id, running.revision, {
    prompt: '这条记忆属于哪个项目？',
    detail: '有多个候选',
    options: [
      { label: '登记为独立项目', value: 'register' },
      { label: '保留原位置', value: 'keep' },
      { label: '暂缓处理', value: 'defer' },
    ],
  })
  let handle: ((request: unknown, response: unknown) => Promise<void>) | undefined
  const context = { webServer: { register: (route: { handler: (request: unknown, response: unknown) => Promise<void> }) => { handle = route.handler; return () => undefined } } }
  const service = {
    projectIdentity: () => ({ id: 'id', rootPath: 'C:\\work\\docs' }),
    maintenanceDirectChildren: async () => [{ name: 'lib' }],
  } as unknown as MemoryService
  const onAnswered = vi.fn()
  registerMemoryMaintenanceRoute(context as never, { service, store: () => store, onAnswered,
    ...(options.maintaining === undefined ? {} : { maintaining: options.maintaining }),
    ...(options.subprojectMaintaining === undefined ? {} : { subprojectMaintaining: options.subprojectMaintaining }) })
  return { store, taskId: task.id, questionId: waiting.question.id, onAnswered, handle: handle! }
}

interface CapturedResponse {
  status: number
  headers: Record<string, string>
  body: Record<string, unknown> | undefined
  writeHead(status: number, headers?: Record<string, string>): void
  end(body?: string): void
}

function responseCapture(): CapturedResponse {
  const response: CapturedResponse = {
    status: 0, headers: {}, body: undefined,
    writeHead(status, headers) { this.status = status; this.headers = headers ?? {} },
    end(body) { this.body = body === undefined ? undefined : JSON.parse(body) as Record<string, unknown> },
  }
  return response
}

function requestOf(method: string, body?: Record<string, unknown>, origin?: string): unknown {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as { url: string; method: string; headers: Record<string, string> }
  request.url = MEMORY_MAINTENANCE_PATH
  request.method = method
  request.headers = { host: 'localhost:3000', ...(origin === undefined ? {} : { origin }) }
  return request
}

describe('memory maintenance question routes', () => {
  it('reports maintenance and subproject-maintenance activity in the same GET response', async () => {
    const f = await createRouteFixture({ maintaining: () => true, subprojectMaintaining: () => true })
    const response = responseCapture()
    await f.handle(requestOf('GET'), response)
    expect(response.status).toBe(200)
    expect(response.body?.maintaining).toBe(true)
    expect(response.body?.subprojectMaintaining).toBe(true)
  })

  it('lists open waiting questions with the shared DTO fields and project name', async () => {
    const f = await createRouteFixture()
    const response = responseCapture()
    await f.handle(requestOf('GET'), response)
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ questions: [{
      id: f.questionId, taskId: f.taskId, projectKey, projectName: 'docs',
      prompt: '这条记忆属于哪个项目？', detail: '有多个候选', revision: 1,
      options: [
        { label: '登记为独立项目', value: 'register' },
        { label: '保留原位置', value: 'keep' },
        { label: '暂缓处理', value: 'defer' },
      ],
    }] })
    expect(JSON.stringify(response.body)).not.toContain('answer')
  })

  it('只返回当前候选的目录名，过滤旧指纹、重复任务和已登记目录，不代替用户回答', async () => {
    const f = await createRouteFixture()
    const { candidate } = f.store.upsertDiscoveryCandidate({ projectKey, name: 'tools', fingerprint: 'current' })
    f.store.setDiscoveryCandidateDecision(candidate.id, candidate.revision, 'independent')
    const { candidate: registered } = f.store.upsertDiscoveryCandidate({ projectKey, name: 'lib', fingerprint: 'lib' })
    f.store.setDiscoveryCandidateDecision(registered.id, registered.revision, 'uncertain')
    for (const [id, directory, fingerprint] of [
      ['a', candidate, 'old'], ['b', candidate, 'current'], ['c', candidate, 'current'], ['d', registered, 'lib'],
    ] as const) {
      f.store.enqueue({ kind: 'project-discovery', projectKey, dedupeKey: id, payload: { candidateId: directory.id, name: directory.name, fingerprint } })
      const task = f.store.claimNext({ leaseOwner: 'worker' })!
      f.store.waitForUser(task.id, task.revision, { id, prompt: '独立保存？', options: [{ label: '登记', value: 'register' }] })
    }
    const response = responseCapture()
    await f.handle(requestOf('GET'), response)
    expect(response.status).toBe(200)
    expect(response.body?.questions).toHaveLength(2)
    expect(response.body?.questions).toContainEqual(expect.objectContaining({ id: 'b', directoryName: 'tools' }))
    expect(JSON.stringify(response.body)).not.toContain('fingerprint')
    expect(f.store.listQuestions({ state: 'open' })).toHaveLength(5)
    expect(f.onAnswered).not.toHaveBeenCalled()
  })

  it('过滤整页旧候选后继续读取相同时间创建的问题', async () => {
    const f = await createRouteFixture()
    f.store.cancel(f.taskId, f.store.get(f.taskId)!.revision)
    for (let index = 0; index < 500; index++) {
      const id = String(index).padStart(3, '0')
      f.store.enqueue({ kind: 'project-discovery', projectKey, dedupeKey: id, payload: { candidateId: 'old', name: 'old', fingerprint: 'old' } })
      const task = f.store.claimNext({ leaseOwner: 'worker' })!
      f.store.waitForUser(task.id, task.revision, { id, prompt: '旧问题' })
    }
    f.store.enqueue({ kind: 'memory-review', projectKey, dedupeKey: 'review' })
    const task = f.store.claimNext({ leaseOwner: 'worker' })!
    f.store.waitForUser(task.id, task.revision, { id: 'last', prompt: '要复核吗？' })
    const response = responseCapture()
    await f.handle(requestOf('GET'), response)
    expect(response.body?.questions).toEqual([expect.objectContaining({ id: 'last' })])
  })

  it('keeps proposed actions on the server and accepts only a short option value', async () => {
    const f = await createRouteFixture()
    f.store.enqueue({ kind: 'memory-review', projectKey, dedupeKey: 'review' })
    const task = f.store.claimNext({ leaseOwner: 'worker' })!
    const { question } = f.store.waitForUser(task.id, task.revision, {
      prompt: '确认维护？', options: [{ label: '同意', value: 'accept', actions: [{ reason: 'x'.repeat(70000) }] }],
    })
    const list = responseCapture()
    await f.handle(requestOf('GET'), list)
    expect(JSON.stringify(list.body)).not.toContain('actions')
    const response = responseCapture()
    await f.handle(requestOf('POST', { id: question.id, revision: question.revision, choice: 'accept' }), response)
    expect(response.status).toBe(200)
    expect(f.store.getQuestion(question.id)?.answer).toEqual({ choice: 'accept' })
  })

  it('accepts a valid same-origin answer, wakes the worker once for the accepted attempt, and hides the answered question', async () => {
    const f = await createRouteFixture()
    const response = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 1, choice: 'register' }), response)
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ ok: true })
    expect(f.onAnswered).toHaveBeenCalledWith(f.taskId)
    expect(f.store.getQuestion(f.questionId)?.state).toBe('answered')
    expect(f.store.get(f.taskId)?.state).toBe('pending')
    const listed = responseCapture()
    await f.handle(requestOf('GET'), listed)
    expect(listed.body).toEqual({ questions: [] })

    const retry = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 1, choice: 'register' }), retry)
    expect(retry.status).toBe(200)
    expect(retry.body).toEqual({ ok: true })
    expect(f.store.getQuestion(f.questionId)?.revision).toBe(2)
    expect(f.onAnswered).toHaveBeenCalledTimes(1)
  })

  it('rejects wrong revisions, unknown options, defer and unknown question ids without changing state', async () => {
    const f = await createRouteFixture()
    const before = f.store.getQuestion(f.questionId)!
    const wrongRevision = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 2, choice: 'register' }), wrongRevision)
    expect(wrongRevision.status).toBe(409)
    const unknownChoice = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 1, choice: 'delete_everything' }), unknownChoice)
    expect(unknownChoice.status).toBe(400)
    const defer = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 1, choice: 'defer' }), defer)
    expect(defer.status).toBe(400)
    const unknown = responseCapture()
    await f.handle(requestOf('POST', { id: 'missing', revision: 1, choice: 'register' }), unknown)
    expect(unknown.status).toBe(404)
    expect(f.store.getQuestion(f.questionId)).toMatchObject({ state: 'open', revision: before.revision, answer: null })
    expect(f.onAnswered).not.toHaveBeenCalled()
    for (const response of [wrongRevision, unknownChoice, defer, unknown]) expect(Object.keys(response.body!)).toEqual(['error'])
  })

  it('rejects cross-origin mutations before reading their body', async () => {
    const f = await createRouteFixture()
    const response = responseCapture()
    await f.handle(requestOf('POST', { id: f.questionId, revision: 1, choice: 'register' }, 'https://evil.example'), response)
    expect(response.status).toBe(403)
    expect(response.body).toEqual({ error: 'Cross-origin request rejected.' })
    expect(f.store.getQuestion(f.questionId)?.state).toBe('open')
    expect(f.onAnswered).not.toHaveBeenCalled()
  })

  it('returns an empty question list when maintenance storage is not open', async () => {
    let handler: ((request: unknown, response: unknown) => Promise<void>) | undefined
    const context = { webServer: { register: (route: { handler: (request: unknown, response: unknown) => Promise<void> }) => { handler = route.handler; return () => undefined } } }
    registerMemoryMaintenanceRoute(context as never, { service: {} as MemoryService, store: () => undefined })
    const response = responseCapture()
    await handler!(requestOf('GET'), response)
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ questions: [] })
  })
})
