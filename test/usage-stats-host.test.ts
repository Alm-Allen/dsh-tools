import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/index.ts'
import type { GenerateOptions, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import { installUsageStatsCapture, type UsageStatsStreamListener } from '../src/host/usage-stats/capture.ts'
import { installUsageStats } from '../src/host/usage-stats/index.ts'
import { registerUsageStatsRoute } from '../src/host/usage-stats/routes.ts'
import { usageStatsDatabasePath, UsageStatsStore, type UsageStatsEntry } from '../src/host/usage-stats/store.ts'
import { USAGE_STATS_PATH, type UsageStatsDto } from '../src/shared/usage-stats.ts'

const tempDirs: string[] = []
const stores: UsageStatsStore[] = []

afterEach(async () => {
  for (const store of stores.splice(0)) store.close()
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function createStore(now?: () => number): Promise<{ store: UsageStatsStore; filePath: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-usage-stats-'))
  tempDirs.push(dir)
  const filePath = path.join(dir, 'usage-stats.sqlite')
  const store = new UsageStatsStore({ filePath, ...(now === undefined ? {} : { now }) })
  stores.push(store)
  return { store, filePath }
}

function localTime(year: number, month: number, date: number, hour: number, minute = 0): number {
  return new Date(year, month, date, hour, minute).getTime()
}

function entryOf(at: number, provider: string, model: string, overrides: Partial<Omit<UsageStatsEntry, 'at' | 'provider' | 'model'>> = {}): UsageStatsEntry {
  return { at, provider, model, durationMs: 100, requests: 1, input: 10, hit: 2, output: 3, reported: 1, ...overrides }
}

function requestOf(provider = 'provider-a', model = 'model-a'): GenerateOptions {
  return {
    provider, model,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'TOP-SECRET-PROMPT' }] }],
  } as unknown as GenerateOptions
}

function textChunk(text = 'x'): StreamChunk {
  return { type: 'text-delta', index: 0, text }
}

function usageChunk(usage: TokenUsage): StreamChunk {
  return { type: 'usage', usage }
}

function stopChunk(): StreamChunk {
  return { type: 'finish', reason: { kind: 'stop' } }
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

interface CaptureHarness {
  readonly listener: UsageStatsStreamListener
  readonly cleanup: () => void
  readonly state: { registrationEvent?: string; registrationOptions?: unknown; disposed: boolean }
}

function captureHarness(record: (entry: UsageStatsEntry) => void, now?: () => number): CaptureHarness {
  const state: { registrationEvent?: string; registrationOptions?: unknown; disposed: boolean } = { disposed: false }
  const listenerList: UsageStatsStreamListener[] = []
  const context = {
    on(event: string, listener: UsageStatsStreamListener, options?: { global?: boolean }) {
      state.registrationEvent = event
      state.registrationOptions = options
      listenerList.push(listener)
      return () => { state.disposed = true }
    },
  }
  const cleanup = installUsageStatsCapture(context as never, record, now)
  return { listener: listenerList[0]!, cleanup, state }
}

function responseCapture(): { status: number; headers: Record<string, string>; body?: Record<string, unknown>; writeHead: (status: number, headers?: Record<string, string>) => void; end: (body?: string) => void } {
  const response = {
    status: 0, headers: {} as Record<string, string>, body: undefined as Record<string, unknown> | undefined,
    writeHead(status: number, headers?: Record<string, string>) { this.status = status; this.headers = headers ?? {} },
    end(body?: string) { this.body = body === undefined ? undefined : JSON.parse(body) as Record<string, unknown> },
  }
  return response
}

function httpRequest(method: string, suffix = ''): IncomingMessage {
  return { url: USAGE_STATS_PATH + suffix, method, headers: { host: 'localhost:3000' } } as unknown as IncomingMessage
}

function dtoOf(body: Record<string, unknown> | undefined): UsageStatsDto {
  expect(body?.ok).toBe(true)
  return body?.value as UsageStatsDto
}

describe('usage stats capture', () => {
  it('透传全部 chunk 和原请求，只记录最后一次 usage 的各口径 Token', async () => {
    const records: UsageStatsEntry[] = []
    let clock = localTime(2026, 2, 15, 9, 30)
    const harness = captureHarness(entry => records.push(entry), () => clock)
    expect(harness.state.registrationEvent).toBe('llm/stream')
    expect(harness.state.registrationOptions).toEqual({ global: true })
    const request = requestOf()
    const before = JSON.stringify(request)
    const chunks: StreamChunk[] = [
      textChunk('hello'),
      usageChunk({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: 5, totalTokens: 6 }),
      usageChunk({ inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 30, reasoningTokens: 15, totalTokens: 999 }),
      stopChunk(),
    ]
    let nextCalls = 0
    const returned = harness.listener(request, () => {
      nextCalls += 1
      return (async function* () { for (const chunk of chunks) yield chunk })()
    })
    expect(nextCalls).toBe(1)
    expect(records).toHaveLength(0)
    clock += 125
    const received = await collect(returned)
    expect(received).toHaveLength(chunks.length)
    for (let index = 0; index < chunks.length; index += 1) expect(received[index]).toBe(chunks[index])
    expect(nextCalls).toBe(1)
    expect(JSON.stringify(request)).toBe(before)
    expect(records).toEqual([{
      at: localTime(2026, 2, 15, 9, 30), provider: 'provider-a', model: 'model-a', durationMs: 125,
      requests: 1, input: 130, hit: 20, output: 40, reported: 1,
    }])
    expect(JSON.stringify(records[0])).not.toContain('TOP-SECRET')
    harness.cleanup()
    expect(harness.state.disposed).toBe(true)
  })

  it('同步异常、流中异常和消费中断都记录一次请求并原样传播', async () => {
    const records: UsageStatsEntry[] = []
    const harness = captureHarness(entry => records.push(entry))
    const syncError = new Error('sync boom')
    let thrown: unknown
    try {
      harness.listener(requestOf(), () => { throw syncError })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBe(syncError)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ requests: 1, reported: 0, input: 0, hit: 0, output: 0 })

    const streamError = new Error('stream boom')
    const failing = harness.listener(requestOf('p2', 'm2'), () => (async function* () {
      yield usageChunk({ inputTokens: 3, outputTokens: 4 })
      throw streamError
    })())
    await expect(collect(failing)).rejects.toBe(streamError)
    expect(records[1]).toMatchObject({ provider: 'p2', model: 'm2', requests: 1, reported: 1, input: 3, hit: 0, output: 4 })

    let sourceClosed = false
    const source = (async function* () {
      try {
        yield textChunk('one')
        yield usageChunk({ inputTokens: 99, outputTokens: 99 })
        yield textChunk('never')
      } finally { sourceClosed = true }
    })()
    for await (const chunk of harness.listener(requestOf('p3', 'm3'), () => source)) {
      expect(chunk.type).toBe('text-delta')
      break
    }
    expect(sourceClosed).toBe(true)
    expect(records[2]).toMatchObject({ provider: 'p3', model: 'm3', requests: 1, reported: 0 })

    const aborted: StreamChunk = { type: 'finish', reason: { kind: 'aborted', failure: { message: 'cancelled', code: 'ABORTED' } } }
    await collect(harness.listener(requestOf('p4', 'm4'), () => (async function* () { yield aborted })()))
    expect(records[3]).toMatchObject({ provider: 'p4', model: 'm4', requests: 1, reported: 0 })
  })

  it('没有 usage 的普通流也记录请求；计数或写入异常不改变原流', async () => {
    const records: UsageStatsEntry[] = []
    const harness = captureHarness(entry => records.push(entry))
    const plain = await collect(harness.listener(requestOf(), () => (async function* () { yield textChunk(); yield stopChunk() })()))
    expect(plain).toHaveLength(2)
    expect(records).toEqual([expect.objectContaining({ requests: 1, reported: 0, input: 0, hit: 0, output: 0 })])

    const broken = captureHarness(() => { throw new Error('disk full') }, () => { throw new Error('clock broke') })
    const chunks: StreamChunk[] = [textChunk('still here'), usageChunk({ inputTokens: 1, outputTokens: 1 })]
    const received = await collect(broken.listener(requestOf(), () => (async function* () { for (const chunk of chunks) yield chunk })()))
    expect(received).toEqual(chunks)
  })
})

describe('usage stats store and query', () => {
  it('按本地自然日和小时生成完整 labels，并按 index、provider、model 稀疏汇总', async () => {
    const { store } = await createStore()
    const now = localTime(2026, 5, 30, 12)
    store.record(entryOf(localTime(2026, 5, 30, 10, 5), 'p1', 'm1', { durationMs: 100, input: 10, hit: 2, output: 3, reported: 1 }))
    store.record(entryOf(localTime(2026, 5, 30, 10, 55), 'p1', 'm1', { durationMs: 50, input: 5, hit: 1, output: 7, reported: 1 }))
    store.record(entryOf(localTime(2026, 5, 30, 23, 59), 'p2', 'm2', { durationMs: 7, input: 0, hit: 0, output: 0, reported: 0 }))
    store.record(entryOf(localTime(2026, 5, 29, 12), 'p1', 'm1', { durationMs: 11, input: 1, hit: 1, output: 1 }))
    store.record(entryOf(localTime(2026, 5, 1, 12), 'boundary-in', 'b', { durationMs: 13 }))
    store.record(entryOf(localTime(2026, 4, 31, 12), 'boundary-out', 'b', { durationMs: 17 }))

    const day = store.query('24h', now)
    expect(day.labels).toHaveLength(24)
    expect(day.labels[0]).toBe('00:00')
    expect(day.labels[23]).toBe('23:00')
    expect(day.buckets).toContainEqual({ index: 10, provider: 'p1', model: 'm1', requests: 2, durationMs: 150, input: 15, hit: 3, output: 10, reported: 2 })
    expect(day.buckets).toContainEqual({ index: 23, provider: 'p2', model: 'm2', requests: 1, durationMs: 7, input: 0, hit: 0, output: 0, reported: 0 })
    expect(day.buckets.every(bucket => bucket.requests > 0)).toBe(true)
    expect(day.buckets.some(bucket => bucket.provider === 'boundary-in')).toBe(false)

    const seven = store.query('7d', now)
    expect(seven.labels).toEqual(['2026-06-24', '2026-06-25', '2026-06-26', '2026-06-27', '2026-06-28', '2026-06-29', '2026-06-30'])
    expect(seven.buckets.find(bucket => bucket.index === 5 && bucket.provider === 'p1')).toMatchObject({ requests: 1, input: 1, hit: 1, output: 1 })
    expect(seven.buckets.some(bucket => bucket.provider === 'boundary-in')).toBe(false)

    const thirty = store.query('30d', now)
    expect(thirty.labels).toHaveLength(30)
    expect(thirty.labels[0]).toBe('2026-06-01')
    expect(thirty.labels[29]).toBe('2026-06-30')
    expect(thirty.buckets).toContainEqual({ index: 0, provider: 'boundary-in', model: 'b', requests: 1, durationMs: 13, input: 10, hit: 2, output: 3, reported: 1 })
    expect(thirty.buckets.some(bucket => bucket.provider === 'boundary-out')).toBe(false)
  })

  it('重启后保留数据，且不把提示词或其他正文写入数据库', async () => {
    const { store, filePath } = await createStore()
    const at = localTime(2026, 5, 30, 10)
    store.record(entryOf(at, 'p1', 'm1'))
    store.close()
    const reopened = new UsageStatsStore({ filePath })
    stores.push(reopened)
    expect(reopened.query('24h', at).buckets).toHaveLength(1)
    reopened.close()
    const db = new DatabaseSync(filePath)
    const columns = (db.prepare('PRAGMA table_info(usage_stats_hourly)').all() as Array<{ name: string }>).map(column => column.name)
    db.close()
    expect(columns).not.toContain('messages')
    expect(columns).not.toContain('prompt')
  })

  it('uses the toolbox storage directory under the DSH home', () => {
    expect(usageStatsDatabasePath(path.join('C:\\home', 'demo'))).toBe(path.join('C:\\home', 'demo', 'storages', 'dsh-tools-usage-stats', 'usage-stats.sqlite'))
  })
})

describe('usage stats route and installer', () => {
  it('精简思考重新发送冻结的请求时只统计一次实际调用', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-usage-seed-'))
    tempDirs.push(dir)
    vi.stubEnv('DSH_HOME', dir)
    const listeners: UsageStatsStreamListener[] = []
    const cleanup: Array<() => void> = []
    const record = vi.spyOn(UsageStatsStore.prototype, 'record')
    let calls = 0
    const llm = {
      stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
        let index = 0
        const next = (): AsyncIterable<StreamChunk> => {
          const listener = listeners[index++]
          if (listener) return listener(request, next)
          calls++
          expect(request.messages.length).toBeGreaterThan(1)
          return (async function* () { yield usageChunk({ inputTokens: 10, outputTokens: 5 }); yield stopChunk() })()
        }
        return next()
      },
    }
    const context = {
      get: (name: string) => name === 'llm' ? llm : undefined,
      on: (name: string, listener: UsageStatsStreamListener) => {
        if (name === 'llm/stream') listeners.push(listener)
        return () => undefined
      },
      effect: (run: () => () => void, label: string) => {
        if (label === 'dsh-tools: usage stats' || label === 'dsh-tools: reasoning seed') cleanup.push(run())
      },
      inject: () => undefined,
      webServer: { register: () => () => undefined },
    }
    try {
      apply(context as never, { reasoningSeed: { get: () => true } })
      const request = Object.freeze({ ...requestOf(), tools: [{ name: 'demo', description: 'demo', parameters: {} }] })
      await collect(llm.stream(request))
      expect(calls).toBe(1)
      expect(record).toHaveBeenCalledTimes(1)
      expect(record.mock.calls[0]?.[0]).toMatchObject({ requests: 1, input: 10, output: 5 })
    } finally {
      for (const dispose of cleanup) dispose()
      record.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('注册精确只读 GET 路由，校验 range 并隐藏内部错误', async () => {
    const now = localTime(2026, 5, 30, 10)
    const { store } = await createStore(() => now)
    store.record(entryOf(now, 'p1', 'm1'))
    let registered: { kind: string; path: string; handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> } | undefined
    let unregistered = false
    const context = { webServer: { register: (route: typeof registered) => { registered = route; return () => { unregistered = true } } } }
    const cleanup = registerUsageStatsRoute(context as never, store)
    expect(registered?.kind).toBe('exact')
    expect(registered?.path).toBe(USAGE_STATS_PATH)

    const success = responseCapture()
    await registered!.handler(httpRequest('GET', '?range=24h'), success as unknown as ServerResponse)
    expect(success.status).toBe(200)
    expect(dtoOf(success.body).labels).toHaveLength(24)
    expect(dtoOf(success.body).buckets[0]).toMatchObject({ index: 10, provider: 'p1', model: 'm1', requests: 1 })

    const missing = responseCapture()
    await registered!.handler(httpRequest('GET'), missing as unknown as ServerResponse)
    expect(dtoOf(missing.body).labels).toHaveLength(30)

    const invalid = responseCapture()
    await registered!.handler(httpRequest('GET', '?range=1y'), invalid as unknown as ServerResponse)
    expect(invalid.status).toBe(400)
    expect(invalid.body).toMatchObject({ ok: false })
    expect(typeof invalid.body?.error).toBe('string')

    const wrongMethod = responseCapture()
    await registered!.handler(httpRequest('POST', '?range=24h'), wrongMethod as unknown as ServerResponse)
    expect(wrongMethod.status).toBe(405)
    cleanup()
    expect(unregistered).toBe(true)

    const leaking = responseCapture()
    const throwing = { query: () => { throw new Error('internal path secret') } }
    let leakRegistered: typeof registered | undefined
    registerUsageStatsRoute({ webServer: { register: (route: typeof registered) => { leakRegistered = route; return () => undefined } } } as never, throwing)
    await leakRegistered!.handler(httpRequest('GET', '?range=24h'), leaking as unknown as ServerResponse)
    expect(leaking.status).toBe(500)
    expect(JSON.stringify(leaking.body)).not.toContain('secret')
  })

  it('installer 懒创建数据库，事件写入后路由可见，并能一次释放监听和路由', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-usage-install-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'nested', 'usage.sqlite')
    let clock = localTime(2026, 5, 30, 10)
    let listener: UsageStatsStreamListener | undefined
    let handler: ((request: IncomingMessage, response: ServerResponse) => Promise<void>) | undefined
    let listenerDisposed = false
    let routeDisposed = false
    const context = {
      on(_event: string, value: UsageStatsStreamListener) { listener = value; return () => { listenerDisposed = true } },
      webServer: { register(route: { handler: typeof handler }) { handler = route.handler; return () => { routeDisposed = true } } },
    }
    const cleanup = installUsageStats(context as never, { filePath, now: () => clock })
    expect(existsSync(filePath)).toBe(false)
    const before = responseCapture()
    await handler!(httpRequest('GET', '?range=24h'), before as unknown as ServerResponse)
    expect(before.status).toBe(200)
    expect(dtoOf(before.body).buckets).toEqual([])
    expect(existsSync(filePath)).toBe(false)

    const returned = listener!(requestOf('p1', 'm1'), () => (async function* () { yield usageChunk({ inputTokens: 8, outputTokens: 9 }); yield stopChunk() })())
    clock += 5
    await collect(returned)
    expect(existsSync(filePath)).toBe(true)
    const after = responseCapture()
    await handler!(httpRequest('GET', '?range=24h'), after as unknown as ServerResponse)
    expect(dtoOf(after.body).buckets).toContainEqual({ index: 10, provider: 'p1', model: 'm1', requests: 1, durationMs: 5, input: 8, hit: 0, output: 9, reported: 1 })
    cleanup()
    expect(listenerDisposed).toBe(true)
    expect(routeDisposed).toBe(true)
  })
})
