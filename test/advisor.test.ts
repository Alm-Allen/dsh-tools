import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AdvisorService } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'
import { ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET } from '../src/shared/advisor-contracts.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

function defaults(): AdvisorDefaults {
  return { enabled: false, selection: null, maxTokens: 4096, timeoutMs: 540000, maxRetries: 1, contextTokenBudget: 100000, sessionTokenBudget: ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET }
}

describe('advisor state store', () => {
  it('inherits the user default and keeps a session override separate', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(defaults, file)
    const initial = await store.state('session-a')
    expect(initial.enabled).toBe(false)
    expect(initial.selection).toBeNull()
    const updated = await store.update('session-a', { enabled: true, selection: { provider: 'demo', model: 'reviewer' } })
    expect(updated.enabled).toBe(true)
    expect(updated.selection).toEqual({ provider: 'demo', model: 'reviewer' })
    const other = await store.state('session-b')
    expect(other.enabled).toBe(false)
    expect(other.selection).toBeNull()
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
      resolveModelInfo: async () => ({ contextWindow: 200000, maxTokens: 8192, inputModalities: ['text', 'image'] }),
    }
    const service = new AdvisorService(store, llm)
    const agent = {
      id: 'session-a',
      session: {
        id: 'session-a',
        deriveMessages: () => [createUserMessage({ content: [{ type: 'text', text: 'Implement the feature' }], source: { kind: 'user' } })],
      },
    }
    const result = await service.consult({ question: 'Check completeness', focus: 'completion' }, agent, new AbortController().signal)
    expect(result.status).toBe('ok')
    expect(result.advice).toContain('completion criteria')
    expect(request).toMatchObject({ provider: 'demo', model: 'reviewer', reasoningEffort: 'high', purpose: 'advisor', tools: [] })
    expect(request?.system).toContain('你是一名只读顾问')
    expect(request?.system).toContain('输出约定')
  })
})
