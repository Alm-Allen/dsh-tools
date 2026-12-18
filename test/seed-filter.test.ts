import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readReasoningSeedModels, type ReasoningSeedCatalogReader } from '../src/host/seed/model-catalog.ts'
import { installReasoningSeed } from '../src/host/seed/reasoning-seed.ts'
import { ReasoningSeedSessionStore } from '../src/host/seed/session-store.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

describe('reasoning seed model filter', () => {
  it('keeps every model enabled by default and persists disabled ids beside session overrides', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-seed-filter-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const store = new ReasoningSeedSessionStore(file)
    expect(await store.modelEnabledAsync('alpha')).toBe(true)
    await store.setEnabled('session-a', false, true)
    await store.setEnabled('session-b', false, false)
    await store.setDisabledModels(['alpha', ' alpha ', 'beta'])
    expect(await store.disabledModels()).toEqual(['alpha', 'beta'])
    expect(await store.modelEnabledAsync('alpha')).toBe(false)
    expect(await store.modelEnabledAsync('gamma')).toBe(true)

    const reloaded = new ReasoningSeedSessionStore(file)
    expect(await reloaded.disabledModels()).toEqual(['alpha', 'beta'])
    expect(await reloaded.enabledAsync('session-a', true)).toBe(false)
    expect(await reloaded.enabledAsync('session-b', true)).toBe(false)
  })

  it('reports provider groups and isolates a provider whose catalog cannot be read', async () => {
    const catalog: ReasoningSeedCatalogReader = {
      listProviders: () => [
        { id: 'alpha', name: 'Alpha' },
        { id: 'broken', name: 'Broken' },
        { id: 'empty' },
      ],
      listModels: async (provider) => {
        if (provider === 'broken') throw new Error('catalog unavailable')
        if (provider === 'empty') return []
        return [
          { id: 'model-a', name: 'Model A' },
          { id: 'model-a', name: 'Model A duplicate' },
          { id: 'model-b' },
        ]
      },
    }
    const snapshot = await readReasoningSeedModels(catalog)
    expect(snapshot.groups).toEqual([{
      id: 'alpha',
      name: 'Alpha',
      models: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'model-b' }],
    }])
    expect(snapshot.failures).toEqual([{ id: 'broken', name: 'Broken', message: 'catalog unavailable' }])
  })

  it('does not seed a request whose model id is filtered out', async () => {
    const listeners: Array<(request: unknown, next: () => AsyncIterable<{ type: string }>) => AsyncIterable<{ type: string }>> = []
    installReasoningSeed({
      on: (_event, listener) => { listeners.push(listener as never); return () => undefined },
    }, {
      enabled: async () => true,
      allowModel: async (model) => model !== 'blocked',
    })
    const run = async (model: string) => {
      const request = {
        provider: 'demo',
        model,
        tools: [{}],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      }
      let nextCalls = 0
      const next = async function* () { nextCalls += 1; yield { type: 'done' } }
      for await (const _chunk of listeners[0]!(request, next)) { /* consume */ }
      return { nextCalls, messages: request.messages }
    }
    const blocked = await run('blocked')
    expect(blocked.nextCalls).toBe(1)
    expect(blocked.messages).toHaveLength(1)
    const excluded = await run('custom-GpT-model')
    expect(excluded.nextCalls).toBe(1)
    expect(excluded.messages).toHaveLength(1)
    const allowed = await run('allowed')
    expect(allowed.nextCalls).toBe(1)
    expect(allowed.messages.length).toBeGreaterThan(1)
  })

  it('never seeds when the Session switch is off or no switch reader was installed', async () => {
    const listeners: Array<(request: unknown, next: () => AsyncIterable<{ type: string }>) => AsyncIterable<{ type: string }>> = []
    const mount = (options?: { enabled?: (sessionId?: string) => Promise<boolean> }) => {
      installReasoningSeed({
        on: (_event, listener) => { listeners.push(listener as never); return () => undefined },
      }, options)
    }
    const run = async () => {
      const request = {
        provider: 'demo',
        model: 'model',
        sessionId: 'session-a',
        tools: [{}],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
      }
      let nextCalls = 0
      const next = async function* () { nextCalls += 1; yield { type: 'done' } }
      for await (const _chunk of listeners.at(-1)!(request, next)) { /* consume */ }
      return { nextCalls, length: request.messages.length }
    }
    mount({ enabled: async () => false })
    expect(await run()).toEqual({ nextCalls: 1, length: 1 })
    mount()
    expect(await run()).toEqual({ nextCalls: 1, length: 1 })
  })
})
