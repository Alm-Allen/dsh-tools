import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installMemory } from '../src/host/memory/index.ts'
import { MemoryService } from '../src/host/memory/service.ts'
import {
  formatMemoryOverview,
  formatMemoryProjectOverview,
  installMemoryOverview,
  MEMORY_OVERVIEW_SOURCE_KIND,
  MEMORY_OVERVIEW_SUMMARY,
} from '../src/host/memory/memory-overview.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME

afterEach(async () => {
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-memory-overview-${label}-`))
  tempDirs.push(dir)
  return dir
}

const route = { provider: 'review', model: 'reader' }
const user = { source: { kind: 'user' }, content: [{ type: 'text', text: '界面用什么框架？' }] }
const runtime = { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '宿主提醒' }] }
const OVERVIEW_HEADER = '项目记忆结构：memory_search 和 memory_vector_search 默认检索本项目及直接子项目'

function parseMemoryProjectOverview(text: string) {
  const split = text.indexOf('\n')
  expect(split).toBeGreaterThan(-1)
  const rest = text.slice(split + 1)
  const end = rest.indexOf('\n\n')
  return JSON.parse(end === -1 ? rest : rest.slice(0, end)) as {
    current: { project: string; total: number; reviewCount: number; untaggedCount: number; tagCounts: { tag: string; count: number }[] }
    subprojects: { project: string; total: number; reviewCount: number; untaggedCount: number; tagCounts: { tag: string; count: number }[] }[]
  }
}

interface StepDecision {
  kind: 'enter' | 'reject'
  messages: typeof user[]
  startsRequestSeries?: boolean
}
type PreStepHandler = (payload: { agent: unknown; turn: number; step: number; signal: AbortSignal }, next: () => Promise<StepDecision>) => Promise<StepDecision>

function createHarness() {
  let preStep: PreStepHandler | undefined
  const warnings: unknown[][] = []
  const systemPromptSections: Array<{ name: string; text: unknown }> = []
  const stream = vi.fn(async function* (_request: unknown) {
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ findings: [{ text: '前端框架是 React', refs: [1] }], conflicts: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const ctx = {
    get: () => undefined,
    llm: { stream, isModelInCatalog: async () => true },
    systemPrompt: { section: (section: { name: string; text: unknown }) => { systemPromptSections.push(section); return () => {} } },
    tools: { include: () => () => {}, guard: () => () => {} },
    webServer: { register: () => () => {} },
    on: (name: string, callback: unknown, options?: { prepend?: boolean }) => {
      if (name === 'agent/pre-step' && options?.prepend) preStep = callback as PreStepHandler
      return () => { if (callback === preStep) preStep = undefined }
    },
    logger: { warn: (...args: unknown[]) => warnings.push(args) },
  } as never
  const enter = (agent: unknown, decision: StepDecision = { kind: 'enter', messages: [user] }, turn = 1, step = 1, signal = new AbortController().signal) =>
    preStep!({ agent, turn, step, signal }, async () => decision)
  return { ctx, enter, stream, warnings, systemPromptSections }
}

function agentFor(project: string, header: Record<string, unknown> = {}) {
  return { id: 'session-1', session: { id: 'session-1', header: { agentPreset: 'standard', cwd: project, ...header }, snapshotEvents: () => [] }, options: {} }
}

describe('session-start memory overview', () => {
  it('formats an empty overview without tag lines', () => {
    expect(formatMemoryOverview({ total: 0, tagCounts: [], untaggedCount: 0 })).toBe('当前项目暂无记忆。')
  })

  it('formats a non-empty overview as a bare bullet list of tag counts', () => {
    expect(formatMemoryOverview({
      total: 5,
      tagCounts: [{ tag: '前端', count: 2 }, { tag: 'work-history', count: 1 }],
      untaggedCount: 2,
    })).toBe('- "前端"：2 条\n- "work-history"：1 条\n- 无标签：2 条')
  })

  it('appends per-tag counts including history without automatically calling a model by default', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const project = await tempDir('project')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(project)
    await service.write(agent, { kind: 'fact', title: '前端约定', content: '使用 React。', tags: ['前端', '共享'] })
    await service.write(agent, { kind: 'fact', title: '前端规范', content: '组件用函数式。', tags: ['前端'] })
    await service.write(agent, { kind: 'note', title: '无标签记录', content: '一条无标签记录。' })
    await service.write(agent, { kind: 'note', title: '工作历史', content: '完成改动。', tags: [WORK_HISTORY_TAG] })

    const stop = installMemoryOverview(h.ctx, service)
    const { messages } = await h.enter(agent)
    expect(h.stream).not.toHaveBeenCalled()
    expect(messages).toHaveLength(2)
    const message = messages[1]!
    const text = message.content[0].text
    expect(text.split('\n')[0]).toBe(OVERVIEW_HEADER)
    const structure = parseMemoryProjectOverview(text)
    expect(structure.current).toMatchObject({ project: '.', total: 4, reviewCount: 0, untaggedCount: 1 })
    expect(Object.fromEntries(structure.current.tagCounts.map(({ tag, count }) => [tag, count]))).toEqual({ '前端': 2, '共享': 1, 'work-history': 1 })
    expect(text).not.toContain('当前项目共有')
    expect(text).not.toContain('含工作历史')
    expect(text).not.toContain('同一条记忆')
    expect(message.source).toMatchObject({ kind: MEMORY_OVERVIEW_SOURCE_KIND, form: 'notice', summary: MEMORY_OVERVIEW_SUMMARY })
    stop()
    service.close()
  })

  it('keeps the empty overview and skips subagents, advisors and missing roots without failing the step', async () => {
    process.env.DSH_HOME = await tempDir('home-empty')
    const project = await tempDir('project-empty')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service, () => ({ model: route }))
    const { messages } = await h.enter(agentFor(project))
    expect(messages).toHaveLength(2)
    const text = messages[1]!.content[0]!.text
    expect(text.split('\n')[0]).toBe(OVERVIEW_HEADER)
    expect(parseMemoryProjectOverview(text)).toEqual({ current: { project: '.', total: 0, reviewCount: 0, tagCounts: [], untaggedCount: 0 }, subprojects: [] })
    for (const header of [{ origin: 'subagent' }, { delegationDepth: 1 }, { agentPreset: 'dsh-tools-advisor' }, { agentPreset: 'chat' }, { agentPreset: 'minimal' }, { agentPreset: 'cordis' }]) {
      expect((await h.enter(agentFor(project, header))).messages).toEqual([user])
    }
    expect((await h.enter(agentFor(project, { agentPreset: 'ptc' }))).messages).toHaveLength(2)
    expect((await h.enter(agentFor(path.join(project, 'missing')))).messages).toEqual([user])
    expect(h.stream).not.toHaveBeenCalled()
    expect(h.warnings).toHaveLength(1)
    stop()
    service.close()
  })

  it('shows direct subproject relative names and counts without content or creating an identity', async () => {
    process.env.DSH_HOME = await tempDir('home-subprojects')
    const project = await tempDir('project-subprojects')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service)
    const agent = agentFor(project)
    expect(parseMemoryProjectOverview((await h.enter(agent)).messages[1]!.content[0]!.text).current.total).toBe(0)
    await expect(fs.stat(path.join(project, '.dsh', 'memory-id'))).rejects.toMatchObject({ code: 'ENOENT' })

    await service.write(agent, { kind: 'fact', title: '根记录', content: '根正文秘密' })
    await fs.mkdir(path.join(project, 'docs'))
    await service.registerProjects(agent, ['docs'])
    await service.write(agent, { kind: 'fact', title: '子记录', content: '子正文秘密' }, 'docs')
    const docsAgent = agentFor(path.join(project, 'docs'))
    await fs.mkdir(path.join(project, 'docs', 'nested'))
    await service.registerProjects(docsAgent, ['nested'])
    await service.write(agentFor(path.join(project, 'docs', 'nested')), { kind: 'fact', title: '深层记录', content: '深层正文秘密' })
    const text = (await h.enter(agentFor(project))).messages[1]!.content[0]!.text
    const structure = parseMemoryProjectOverview(text)
    expect(text.split('\n')[0]).toBe(OVERVIEW_HEADER)
    expect(structure.current).toMatchObject({ project: '.', total: 1 })
    expect(structure.subprojects).toHaveLength(1)
    expect(structure.subprojects).toMatchObject([
      { project: 'docs', total: 1, reviewCount: 0, untaggedCount: 1, tagCounts: [] },
    ])
    expect(text).not.toContain('子正文秘密')
    expect(text).not.toContain('深层正文秘密')
    expect(text).not.toContain('docs/nested')
    expect(text).not.toContain(project)
    const docsText = (await h.enter(docsAgent)).messages[1]!.content[0]!.text
    expect(parseMemoryProjectOverview(docsText).subprojects).toMatchObject([
      { project: 'nested', total: 1, reviewCount: 0, untaggedCount: 1, tagCounts: [] },
    ])
    const overviewFor = (total: number) => ({ total, tagCounts: [], untaggedCount: 0 })
    const formatted = formatMemoryProjectOverview({ current: overviewFor(0), projects: [{ project: '.', overview: overviewFor(0) }, { project: 'docs', overview: overviewFor(2) }, { project: 'docs-other', overview: overviewFor(4) }, { project: 'docs/nested', overview: overviewFor(3) }] })
    expect(parseMemoryProjectOverview(formatted).subprojects.map(item => item.project)).toEqual(['docs', 'docs/nested', 'docs-other'])
    stop()
    service.close()
  })

  it('lists registered descendant scopes when the current directory has no identity without creating a marker', async () => {
    process.env.DSH_HOME = await tempDir('home-orphan-subprojects')
    const project = await tempDir('project-orphan-subprojects')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const stop = installMemoryOverview(h.ctx, service)
    const agent = agentFor(project)
    const child = path.join(project, 'docs')
    await fs.mkdir(child)
    await service.write(agentFor(child), { kind: 'fact', title: '子', content: '子正文' })
    const text = (await h.enter(agent)).messages[1]!.content[0]!.text
    const structure = parseMemoryProjectOverview(text)
    expect(structure.current.total).toBe(0)
    expect(structure.subprojects).toMatchObject([{ project: 'docs', total: 1, untaggedCount: 1 }])
    expect(text).not.toContain('子正文')
    await expect(fs.stat(path.join(project, '.dsh', 'memory-id'))).rejects.toMatchObject({ code: 'ENOENT' })
    stop()
    service.close()
  })

  it('keeps guidance, overview and startup research when periodic reminders are disabled', async () => {
    process.env.DSH_HOME = await tempDir('home-periodic-reminders-disabled')
    const h = createHarness()
    const project = await tempDir('project-periodic-reminders-disabled')
    const seeded = new MemoryService(h.ctx)
    await seeded.write(agentFor(project), { kind: 'note', title: 'UI', content: 'React' })
    seeded.close()
    const stop = installMemory(h.ctx, {
      memoryRuntimeContextEnabled: { get: () => false },
      memoryMaintenanceEnabled: { get: () => false },
      memoryModelRoute: { get: () => route },
    })
    const result = await h.enter(agentFor(project))
    expect(result.messages).toHaveLength(2)
    expect(parseMemoryProjectOverview(result.messages[1]!.content[0]!.text).current.total).toBe(1)
    expect(h.stream).toHaveBeenCalledTimes(1)
    expect(h.systemPromptSections).toHaveLength(2)
    for (const section of h.systemPromptSections) {
      const text = section.text as (context: { session: { header: object } }) => string
      expect(text({ session: { header: { agentPreset: 'standard' } } })).not.toBe('')
      expect(text({ session: { header: { agentPreset: 'chat' } } })).toBe('')
    }
    stop()
  })

  it('uses the current session model for startup research when no memory model is configured', async () => {
    process.env.DSH_HOME = await tempDir('home-startup-session-model')
    const h = createHarness()
    const project = await tempDir('project-startup-session-model')
    const service = new MemoryService(h.ctx)
    const agent = { ...agentFor(project), model: { current: () => ({ provider: 'session-provider', model: 'session-model', reasoningEffort: 'high' }) } }
    await service.write(agent, { kind: 'fact', title: 'UI', content: '使用 React。' })
    const stop = installMemory(h.ctx, {
      memoryMaintenanceEnabled: { get: () => false }, memoryResearchOnStart: { get: () => true },
    })
    const result = await h.enter(agent)
    expect(h.stream).toHaveBeenCalledWith(expect.objectContaining({ provider: 'session-provider', model: 'session-model', reasoningEffort: 'high', purpose: 'memory-research' }))
    expect(result.messages).toHaveLength(2)
    stop()
    service.close()
  })

  it('appends one combined notice after host context, using only the first direct text and current knowledge', async () => {
    process.env.DSH_HOME = await tempDir('home-injection')
    const project = await tempDir('project-injection')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(project)
    const fact = await service.write(agent, { kind: 'fact', title: 'UI', content: '使用 React。', tags: ['前端'] })
    await service.write(agent, { kind: 'note', title: '历史', content: '历史秘密', tags: [WORK_HISTORY_TAG] })
    await fs.mkdir(path.join(project, 'docs'))
    await service.registerProjects(agent, ['docs'])
    await service.write(agent, { kind: 'note', title: '子', content: '子项目秘密' }, 'docs')
    service.close()
    const startup = vi.fn(() => false)
    const selected = vi.fn(() => route)
    const stop = installMemory(h.ctx, {
      memoryMaintenanceEnabled: { get: () => false }, memoryResearchOnStart: { get: startup }, memoryModelRoute: { get: selected },
    })
    const prompt = { ...user, content: [...user.content, { type: 'image', text: '附件秘密' }, { type: 'text', text: ' 为什么？ ' }] }
    const followup = { ...user, content: [{ type: 'text', text: '第二条用户消息' }] }
    const decision: StepDecision = { kind: 'enter', messages: [runtime, prompt, followup, runtime], startsRequestSeries: true }
    startup.mockReturnValue(true)
    const result = await h.enter(agent, decision)
    expect(result.startsRequestSeries).toBe(true)
    expect(result.messages.slice(0, -1)).toEqual(decision.messages)
    const overview = result.messages.at(-1)!
    expect(overview.source.kind).toBe(MEMORY_OVERVIEW_SOURCE_KIND)
    const text = overview.content[0]!.text
    expect(parseMemoryProjectOverview(text).current.tagCounts).toContainEqual({ tag: '前端', count: 1 })
    expect(text).toContain('前端框架是 React" [1]')
    expect(text).toContain(`[1] fact · active · id=${fact.id} · revision=1`)
    expect(h.stream).toHaveBeenCalledTimes(1)
    const request = h.stream.mock.calls[0]![0] as { messages: { content: { text: string }[] }[] }
    expect(request).toMatchObject({ ...route, purpose: 'memory-research', tools: [] })
    expect(JSON.parse(request.messages[0]!.content[0]!.text).query).toBe('界面用什么框架？\n为什么？')
    expect(JSON.stringify(request)).not.toMatch(/宿主提醒|第二条用户消息|附件秘密|子项目秘密|历史秘密|session-1/)
    expect(await h.enter(agent, result)).toBe(result)
    expect(await h.enter(agent, decision, 1, 2)).toBe(decision)
    expect(await h.enter(agent, decision, 2, 1)).toBe(decision)
    expect(h.stream).toHaveBeenCalledTimes(1)
    stop()
  })

  it('does not wake an empty turn or research runtime messages, non-text input or rejected steps', async () => {
    process.env.DSH_HOME = await tempDir('home-no-input')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(await tempDir('project-no-input'))
    await service.write(agent, { kind: 'note', title: 'UI', content: 'React' })
    const stop = installMemoryOverview(h.ctx, service, () => ({ model: route }))
    expect((await h.enter(agent, { kind: 'enter', messages: [] })).messages).toEqual([])
    const rejected: StepDecision = { kind: 'reject', messages: [user] }
    expect(await h.enter(agent, rejected)).toBe(rejected)
    await h.enter(agent, { kind: 'enter', messages: [runtime] })
    await h.enter(agent, { kind: 'enter', messages: [{ ...user, content: [{ type: 'image', text: '附件' }] }] })
    expect(h.stream).not.toHaveBeenCalled()
    stop()
    service.close()
  })

  it('keeps counts on provider failure and drops pending research when the turn is cancelled', async () => {
    process.env.DSH_HOME = await tempDir('home-failure')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(await tempDir('project-failure'))
    await service.write(agent, { kind: 'note', title: 'UI', content: 'React' })
    const stop = installMemoryOverview(h.ctx, service, () => ({ model: route }))
    h.stream.mockImplementationOnce(async function* () { throw new Error('private upstream text') })
    const text = (await h.enter(agent)).messages[1]!.content[0]!.text
    expect(text.split('\n')[0]).toBe(OVERVIEW_HEADER)
    expect(parseMemoryProjectOverview(text).current).toEqual({ project: '.', total: 1, reviewCount: 0, tagCounts: [], untaggedCount: 1 })
    const controller = new AbortController()
    h.stream.mockImplementationOnce(async function* () {
      controller.abort()
      await new Promise(() => {})
    })
    expect((await h.enter(agent, undefined, 1, 1, controller.signal)).messages).toEqual([user])
    expect(h.warnings).toEqual([])
    stop()
    service.close()
  })

  it('counts a memory in every tag and excludes deleted records from the overview', async () => {
    process.env.DSH_HOME = await tempDir('home-count')
    const project = await tempDir('project-count')
    const h = createHarness()
    const service = new MemoryService(h.ctx)
    const agent = agentFor(project)
    const first = await service.write(agent, { kind: 'fact', title: '一', content: '内容。', tags: ['alpha', 'beta'] })
    await service.write(agent, { kind: 'fact', title: '二', content: '内容。', tags: ['alpha'] })
    await service.write(agent, { kind: 'fact', title: '三', content: '内容。' })
    await service.delete(agent, first.id)
    const overview = await service.getOverview(agent)
    expect(overview.total).toBe(2)
    expect(overview.tagCounts).toEqual([{ tag: 'alpha', count: 1 }])
    expect(overview.untaggedCount).toBe(1)
    service.close()
  })
})
