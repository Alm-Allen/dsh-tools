import { describe, expect, it } from 'vitest'
import { insertReasoningSeed, resolveReasoningSeedEnabled, shouldSeedRequest, REASONING_SEED_EXCHANGES } from '../src/host/seed/reasoning-seed.ts'

describe('reasoning seed', () => {
  it('only seeds a tool-carrying main request that still has thinking enabled', () => {
    expect(shouldSeedRequest({ provider: 'demo', model: 'model', tools: [{}] })).toBe(true)
    expect(shouldSeedRequest({ provider: 'demo', model: 'model', tools: [] })).toBe(false)
    expect(shouldSeedRequest({ provider: 'demo', model: 'model', tools: [{}], purpose: 'title' })).toBe(false)
    expect(shouldSeedRequest({ provider: 'demo', model: 'model', tools: [{}], reasoningEffort: 'none' })).toBe(false)
  })

  it('inserts the fixed exchanges without mutating the original messages', () => {
    const messages = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    const seeded = insertReasoningSeed(messages, 'demo', 'model')
    expect(seeded.length).toBeGreaterThan(messages.length)
    expect(seeded.some((message) => message.id?.includes('reasoning-seed'))).toBe(true)
    expect(messages).toHaveLength(1)
    expect(REASONING_SEED_EXCHANGES).toHaveLength(10)
  })

  it('keeps the condensed reasoning default off unless the plugin switch is on', () => {
    expect(resolveReasoningSeedEnabled()).toBe(false)
    expect(resolveReasoningSeedEnabled({})).toBe(false)
    expect(resolveReasoningSeedEnabled({ reasoningSeed: false })).toBe(false)
    expect(resolveReasoningSeedEnabled({ reasoningSeed: true })).toBe(true)
    expect(resolveReasoningSeedEnabled({ reasoningSeed: { get: () => undefined } })).toBe(false)
    expect(resolveReasoningSeedEnabled({ reasoningSeed: { get: () => true } })).toBe(true)
  })
})
