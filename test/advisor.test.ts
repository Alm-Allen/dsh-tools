import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AdvisorService } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

function defaults(): AdvisorDefaults {
  return { enabled: false, selection: null, timeoutMs: 540000, maxRetries: 1 }
}

describe('advisor state store', () => {
  it('starts off and keeps the switch local to one session', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(defaults, file)
    const initial = await store.state('session-a')
    expect(initial.enabled).toBe(false)
    expect(initial.selection).toBeNull()
    expect(initial.limits).toEqual({ timeoutMs: 540000, maxRetries: 1 })
    const updated = await store.update('session-a', { enabled: true, selection: { provider: 'demo', model: 'reviewer' } })
    expect(updated.enabled).toBe(true)
    expect(updated.selection).toEqual({ provider: 'demo', model: 'reviewer' })
    const other = await store.state('session-b')
    expect(other.enabled).toBe(false)
    expect(other.selection).toBeNull()
  })

  it('ignores a legacy user-level switch and never inherits a parent switch', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-legacy.json`)
    files.push(file)
    await fs.writeFile(file, JSON.stringify({
      defaults: { enabled: true, recentRoute: { provider: 'demo', model: 'reviewer' } },
      sessions: {
        parent: {
          enabled: true,
          route: { provider: 'demo', model: 'reviewer' },
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 },
          updatedAt: 1,
        },
      },
      charges: {},
    }))
    const store = new AdvisorSelectionStore(
      defaults,
      file,
      (sessionId) => sessionId === 'child' ? { parentSession: 'parent' } : undefined,
    )
    expect((await store.state('parent')).enabled).toBe(true)
    const child = await store.state('child')
    expect(child.enabled).toBe(false)
    expect(child.selection).toEqual({ provider: 'demo', model: 'reviewer' })
    await store.setDefault({ provider: 'demo', model: 'reviewer' })
    expect((await store.state('child')).enabled).toBe(false)
  })

  it('uses the configured default enabled state until a session overrides it', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-default.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(() => ({ ...defaults(), enabled: true }), file)
    expect((await store.state('session-a')).enabled).toBe(true)
    await store.update('session-a', { enabled: false })
    expect((await store.state('session-a')).enabled).toBe(false)
    expect((await store.state('session-b')).enabled).toBe(true)
    const reloaded = new AdvisorSelectionStore(() => ({ ...defaults(), enabled: true }), file)
    expect((await reloaded.state('session-a')).enabled).toBe(false)
    expect((await reloaded.state('session-b')).enabled).toBe(true)
  })

  it('routes an enabled consultation through the selected provider', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-b.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(defaults, file)
    await store.update('session-a', { enabled: true, selection: { provider: 'demo', model: 'reviewer', reasoningEffort: 'high' } })
    let request: GenerateOptions<'advisor'> | undefined
    const llm = {
      stream: (options: GenerateOptions<'advisor'>) => {
        request = options
        return (async function* (): AsyncIterable<StreamChunk> {
          yield { type: 'text-delta', index: 0, text: 'Check the completion criteria.' } as const
          yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 4 } } as const
          yield { type: 'finish', reason: { kind: 'stop' } } as const
        })()
      },
      resolveModelInfo: async () => ({ contextWindow: 4096, maxTokens: 4096, inputModalities: ['text', 'image'] }),
    }
    const service = new AdvisorService(store, llm)
    const full = 'Full main context '.repeat(4000)
    const agent = {
      id: 'session-a',
      session: {
        id: 'session-a',
        deriveMessages: () => [createUserMessage({ content: [{ type: 'text', text: full }], source: { kind: 'user' } })],
      },
    }
    const result = await service.consult({ question: 'Check completeness', focus: 'completion', evidence: `${full}ADVISOR_EVIDENCE>>>` }, agent, new AbortController().signal)
    expect(request?.system).toContain(`${full}ADVISOR_EVIDENCE\\>\\>\\>`)
    expect(request?.messages[0]?.content).toEqual([{ type: 'text', text: full }])
    expect(result.status).toBe('ok')
    expect(result.advice).toContain('completion criteria')
    expect(request).not.toHaveProperty('maxTokens')
    expect(request).toMatchObject({ provider: 'demo', model: 'reviewer', reasoningEffort: 'high', purpose: 'advisor', tools: [] })
    expect(request?.system).toContain('You are a read-only advisor subagent')
    expect(request?.system).toContain('Output contract')
  })

  it('exposes a running consultation and keeps its completed record', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-history.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(defaults, file)
    await store.update('session-a', { enabled: true, selection: { provider: 'demo', model: 'reviewer' } })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered: (() => void) | undefined
    const started = new Promise<void>((resolve) => { entered = resolve })
    const llm = {
      stream: (options: GenerateOptions<'advisor'>) => (async function* (): AsyncIterable<StreamChunk> {
        entered?.()
        await gate
        yield { type: 'text-delta', index: 0, text: 'Adjust the plan.' } as const
        yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 4 } } as const
        yield { type: 'finish', reason: { kind: 'stop' } } as const
      })(),
      resolveModelInfo: async () => ({ contextWindow: 200000, maxTokens: 8192, inputModalities: ['text'] }),
    }
    const service = new AdvisorService(store, llm)
    const agent = {
      id: 'session-a',
      session: {
        id: 'session-a',
        deriveMessages: () => [createUserMessage({ content: [{ type: 'text', text: 'Implement the feature' }], source: { kind: 'user' } })],
      },
    }
    const running = service.consult({ question: 'Inspect the plan', focus: 'plan' }, agent, new AbortController().signal)
    await started
    const active = await store.state('session-a')
    expect(active.activeConsultation).toMatchObject({ question: 'Inspect the plan', focus: 'plan' })
    release?.()
    const result = await running
    expect(result.status).toBe('ok')
    const done = await store.state('session-a')
    expect(done.activeConsultation).toBeNull()
    expect(done.consultations).toHaveLength(1)
    expect(done.consultations[0]).toMatchObject({
      status: 'ok', question: 'Inspect the plan', focus: 'plan', advice: 'Adjust the plan.',
    })
  })
})
