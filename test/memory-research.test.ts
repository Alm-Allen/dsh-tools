import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import type { OptimizerModel } from '../src/shared/prompt-optimizer.ts'
import { researchMemory } from '../src/host/memory/memory-research.ts'
import { formatMemoryOverview } from '../src/host/memory/memory-overview.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const review = { findings: [{ text: '调拨单的处理方式有冲突。', refs: [1, 2] }], conflicts: [{ reason: '同一渠道的撤单一条要求回补，另一条禁止。', refs: [1, 2] }] }
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

async function setup(output = JSON.stringify(review), finish = 'stop', frozenClock = false) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-memory-research-'))
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-memory-research-other-'))
  const agent = { session: { id: 'private-session-id', header: { cwd: home }, transcript: 'private-conversation' }, model: { current: () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' }) } }
  const during = vi.fn()
  const stream = vi.fn(async function* (_options: unknown) {
    yield { type: 'text-delta', index: 0, text: output.slice(0, 3) }
    during()
    yield { type: 'block-end', index: 0, block: { type: 'text', text: output } }
    yield { type: 'finish', reason: { kind: finish } }
  })
  const isModelInCatalog = vi.fn(async () => true)
  const resolveModelInfo = vi.fn(async () => ({ reasoning: { efforts: [{ id: 'low' }] } }))
  const ctx = { get: () => undefined, llm: { stream, isModelInCatalog, resolveModelInfo } } as never
  let now = 0
  const service = new MemoryService(ctx, { home: () => home, now: () => frozenClock ? 42 : ++now })
  cleanup.push(async () => { service.close(); await fs.rm(home, { recursive: true, force: true }); await fs.rm(other, { recursive: true, force: true }) })
  const seed = await service.write(agent, { kind: 'note', title: 'seed', content: 'seed' })
  const store = service.getStore(seed.projectKey)
  store.clear()
  const controller = new AbortController()
  const run = (includeHistory = false, model: OptimizerModel = { provider: 'review', model: 'reader' }) =>
    researchMemory(ctx, service, agent, '取消调拨时库存怎么处理？', { includeHistory, signal: controller.signal, model })
  const fact = (content: string) => store.write({ kind: 'fact', title: content, content })
  return { agent, service, store, fact, stream, isModelInCatalog, resolveModelInfo, run, during, controller, other }
}

describe('project memory research', () => {
  it('synthesizes different wording, cites only project-scoped sources and marks both sides without rewriting them', async () => {
    const h = await setup()
    const old = h.fact('旧版流程')
    h.store.update(old.id, { status: 'superseded', reason: '不适用' })
    h.store.write({ kind: 'note', title: '历史', content: '上周移除了旧流程', tags: [WORK_HISTORY_TAG] })
    const a = h.fact('仓间移库撤回时不回补数量。')
    const b = h.fact('仓间移库撤回时会回补数量。')
    await h.service.write({ session: { header: { cwd: h.other } } }, { kind: 'fact', title: '外部', content: '其他项目的内容' })
    const result = await h.run()
    expect(result).toMatchObject({ mode: 'research', ...review, sources: [{ id: b.id, ref: 1, revision: 2 }, { id: a.id, ref: 2, revision: 2 }] })
    expect(h.stream).toHaveBeenCalledTimes(1)
    const request = h.stream.mock.calls[0]![0] as { messages: { content: { text: string }[] }[] }
    expect(request).toMatchObject({ provider: 'review', model: 'reader', purpose: 'memory-research', tools: [] })
    expect(request.messages).toHaveLength(1)
    expect(JSON.stringify(request)).not.toMatch(/其他项目|private-session|private-conversation|旧版流程|上周移除/)
    for (const [source, peer] of [[a, b], [b, a]] as const) {
      expect(h.store.get(source.id)).toMatchObject({ content: source.content, revision: 2, status: 'conflicted', reason: expect.stringContaining(peer.id) })
      expect(h.store.previousRevision(source.id, 1)).toEqual(source)
    }
    expect(formatMemoryOverview(h.store.getOverview())).toContain('待核实的项目记忆：2 条')
    await h.run()
    expect(h.store.get(a.id)?.revision).toBe(2)
    h.store.update(a.id, { revision: 2, status: 'active', reason: '已核实当前渠道的规则' })
    h.store.update(b.id, { revision: 2, status: 'superseded', reason: '来自旧渠道约定' })
    expect(h.store.getOverview().reviewCount).toBe(0)
    expect(h.store.list({ knowledgeOnly: true }).map(m => m.id)).toEqual([a.id])
  })

  it('pins the exact provider without inheriting session effort, and accepts a supported override', async () => {
    const h = await setup()
    h.fact('甲')
    h.fact('乙')
    const route = { provider: 'review', model: 'm' }
    expect(await h.run(false, route)).toMatchObject({ mode: 'research' })
    expect(h.isModelInCatalog).toHaveBeenCalledWith('review', 'm')
    expect(h.stream.mock.calls[0]![0]).toMatchObject({ ...route, purpose: 'memory-research', tools: [] })
    expect(h.stream.mock.calls[0]![0]).not.toHaveProperty('reasoningEffort')
    expect(h.resolveModelInfo).not.toHaveBeenCalled()
    const pinned = { ...route, reasoningEffort: 'low' }
    expect(await h.run(false, pinned)).toMatchObject({ mode: 'research' })
    expect(h.resolveModelInfo).toHaveBeenCalledWith('review', 'm', expect.any(AbortSignal))
    expect(h.stream.mock.calls[1]![0]).toMatchObject(pinned)
    expect(await h.run(false, { provider: '', model: '' })).toMatchObject({ mode: 'research' })
    expect(h.stream).toHaveBeenCalledTimes(3)
    expect(h.stream.mock.calls[2]![0]).toMatchObject({ provider: 'p', model: 'm', reasoningEffort: 'high', purpose: 'memory-research', tools: [] })
  })

  it('falls back to the current session model when the configured selection is unavailable', async () => {
    const h = await setup(JSON.stringify({ findings: [{ text: '相关', refs: [1] }], conflicts: [] }))
    const fact = h.fact('取消调拨时库存怎么处理')
    const route = { provider: 'review', model: 'm' }
    h.isModelInCatalog.mockResolvedValueOnce(false)
    for (const selection of [route, { ...route, model: '' }, { ...route, reasoningEffort: 'retired' }]) {
      expect(await h.run(false, selection)).toMatchObject({ mode: 'research' })
    }
    expect(h.stream).toHaveBeenCalledTimes(3)
    expect(h.stream.mock.calls[0]![0]).toMatchObject({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    h.agent.model.current = () => undefined
    expect(await h.run(false, { provider: '', model: '' })).toMatchObject({ mode: 'unavailable' })
    expect(h.stream).toHaveBeenCalledTimes(3)
    h.stream.mockImplementationOnce(async function* () { throw new Error('provider unavailable') })
    h.agent.model.current = () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' })
    expect(await h.run(false, route)).toMatchObject({ mode: 'unavailable' })
    expect(h.stream).toHaveBeenCalledTimes(4)
    expect(h.stream.mock.calls[3]![0]).toMatchObject(route)
    expect(h.store.get(fact.id)).toEqual(fact)
  })

  it('does not send candidates if the project changes while checking the provider', async () => {
    const h = await setup()
    h.fact('甲')
    h.isModelInCatalog.mockImplementationOnce(async () => { h.agent.session.header.cwd = h.other; return true })
    await expect(h.run(false, { provider: 'review', model: 'm' })).rejects.toThrow('项目已切换')
    expect(h.stream).not.toHaveBeenCalled()
  })

  it('stops waiting for a stalled model catalog on cancellation', async () => {
    const h = await setup()
    h.fact('甲')
    h.isModelInCatalog.mockImplementationOnce(() => {
      h.controller.abort()
      return new Promise<boolean>(() => {})
    })
    await expect(h.run(false, { provider: 'review', model: 'm' })).rejects.toMatchObject({ name: 'AbortError' })
    expect(h.stream).not.toHaveBeenCalled()
  })

  it.each([['invalid JSON', '{'], ['bad reference', JSON.stringify({ ...review, findings: [{ refs: [100], text: 'bad' }] })],
    ['self-conflict', JSON.stringify({ ...review, conflicts: [{ reason: 'x', refs: [1, 1] }] })],
    ['unauthorized field', JSON.stringify({ ...review, delete: [1] })], ['unfinished', JSON.stringify(review), 'length']
  ])('falls back without saving any flags for %s', async (_title, output, finish) => {
    const h = await setup(output, finish)
    const a = h.fact('取消调拨单')
    const b = h.fact('其他规则')
    expect(await h.run()).toMatchObject({ mode: 'unavailable' })
    expect(h.store.list()).toEqual([b, a])
  })

  it('does not classify a historical event or a different kind as contradicting a fact', async () => {
    const h = await setup()
    const a = h.fact('调拨取消数量回补。')
    h.store.write({ kind: 'note', title: '历史', content: '曾不回补', tags: [WORK_HISTORY_TAG] })
    expect(await h.run(true)).toMatchObject({ mode: 'unavailable' })
    h.store.write({ kind: 'decision', title: '意图', content: '调整为不回补' })
    expect(await h.run()).toMatchObject({ mode: 'unavailable' })
    expect(h.store.get(a.id)).toEqual(a)
  })

  it('discards the entire review if a cited record changed, even when timestamps match', async () => {
    const h = await setup(JSON.stringify(review), 'stop', true)
    const a = h.fact('甲')
    const b = h.fact('乙')
    h.during.mockImplementation(() => h.store.update(a.id, { content: '新依据' }))
    expect(await h.run()).toMatchObject({ mode: 'unavailable' })
    expect(h.store.get(a.id)).toMatchObject({ content: '新依据', status: 'active' })
    expect(h.store.get(b.id)).toEqual(b)
  })

  it('does not leak results when the project changes or when the caller cancels', async () => {
    const h = await setup()
    const a = h.fact('甲')
    h.fact('乙')
    h.during.mockImplementationOnce(() => { h.agent.session.header.cwd = h.other })
    await expect(h.run()).rejects.toThrow('项目已切换')
    expect(h.store.get(a.id)).toEqual(a)
    expect(await h.run()).toMatchObject({ mode: 'empty' })
    expect(h.stream).toHaveBeenCalledTimes(1)
    await h.service.write(h.agent, { kind: 'note', title: '当前', content: '内容' })
    h.during.mockImplementationOnce(() => h.controller.abort())
    await expect(h.run()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('bounds large requests and retains older matching knowledge outside the recent window', async () => {
    const h = await setup('{"findings":[],"conflicts":[]}')
    h.fact('取消调拨时库存怎么处理')
    for (let i = 0; i < 90; i++) h.fact('无关信息'.repeat(260) + i)
    expect(await h.run()).toMatchObject({ mode: 'research', partial: true })
    const request = h.stream.mock.calls[0]![0] as { messages: { content: { text: string }[] }[] }
    const payload = request.messages[0]!.content[0]!.text
    expect(payload.length).toBeLessThan(21_100)
    expect(JSON.parse(payload).records[0].content).toBe('取消调拨时库存怎么处理')
  })
})
