import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolGuard } from '@deepseek-ai/dsh-tools'
import { AdvisorService, createAdvisorVisibility, installAdvisor, type createAdvisorStateHandler } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'
import { isToolNameVisible, isToolVisible } from '../src/host/advisor/tool-visibility.ts'
import { ADVISOR_STATE_PATH, CONSULT_ADVISOR_TOOL_NAME } from '../src/shared/advisor-contracts.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

function defaults(): AdvisorDefaults {
  return { enabled: false, selection: null, timeoutMs: 540000, maxRetries: 1 }
}

describe('advisor access', () => {
  it('keeps the advisor hidden from existing and new subagents across switch updates', async ({ onTestFinished }) => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-access.json`)
    files.push(file)
    const makeAgent = (id: string, header: object) => {
      const release = vi.fn()
      const restrict = vi.fn(() => release)
      return { id, session: { id, header }, ctx: { tools: { restrict }, fiber: { isReady: true } }, release }
    }
    const main = makeAgent('main', { parentSession: 'previous', origin: 'rewind' })
    const child = makeAgent('child', { parentSession: 'main', origin: 'subagent' })
    const nested = makeAgent('nested', { delegationDepth: 2 })
    const unmasked = makeAgent('unmasked', { origin: 'subagent' })
    unmasked.ctx.tools.restrict.mockImplementation(() => { throw new Error('scope unavailable') })
    const agents = [nested, unmasked]
    let created: (payload: { agent: unknown }) => Promise<void>
    let tool: ToolDefinition
    let guard: ToolGuard
    let update: ReturnType<typeof createAdvisorStateHandler>
    const systemPrompt = {
      assemble: async (_context: { agent: unknown }) => ({ tools: [{ name: 'write' }, { name: CONSULT_ADVISOR_TOOL_NAME }] }),
    }
    const dispose = installAdvisor({
      logger: { warn: vi.fn() },
      get: (key: string) => key === 'agents' ? { list: () => agents } : undefined,
      on(event: string, listener: typeof created) {
        if (event === 'agent/created') created = listener
        return () => {}
      },
      tools: {
        register(definition: ToolDefinition) { tool = definition; return () => {} },
        guard(check: ToolGuard) { guard = check; return () => {} },
      },
      systemPrompt,
      webServer: { register(route: { path: string; handler: typeof update }) { if (route.path === ADVISOR_STATE_PATH) update = route.handler; return () => {} } },
    } as never, { advisorDefaultEnabled: true, advisorProvider: 'demo', advisorModel: 'reviewer' }, file)
    onTestFinished(dispose)
    agents.push(main, child)
    await created!({ agent: main })
    await created!({ agent: child })
    expect(isToolVisible(tool!, main)).toBe(true)
    main.ctx.fiber.isReady = false
    expect(isToolVisible(tool!, main)).toBe(false)
    main.ctx.fiber.isReady = true
    expect(guard!({ name: CONSULT_ADVISOR_TOOL_NAME, agent: main } as never)).toBeUndefined()
    expect(guard!({ name: CONSULT_ADVISOR_TOOL_NAME } as never)).toBeTruthy()
    expect(isToolVisible(tool!, child)).toBe(false)
    const advisor = makeAgent('advisor', { origin: 'subagent', agentPreset: 'dsh-tools-advisor' })
    await created!({ agent: advisor })
    expect(guard!({ name: 'run_code', agent: advisor } as never)).toBeUndefined()
    expect(guard!({ name: 'read', agent: advisor } as never)).toBeTruthy()
    const nestedCall = (name: string) => guard!({ name, agent: advisor, parent: { token: Symbol() } } as never)
    expect(nestedCall('read')).toBeUndefined()
    expect(nestedCall('apply_patch')).toBeUndefined()
    for (const name of ['write', 'edit', 'run_code', 'consult_advisor', 'timeline_tasks', 'cua_run_code']) {
      expect(nestedCall(name)).toBeTruthy()
    }
    const broken = makeAgent('broken', advisor.session.header)
    broken.ctx.tools.restrict.mockImplementation(() => { throw new Error('mask rejected') })
    await created!({ agent: broken })
    expect(guard!({ name: 'run_code', agent: broken } as never)).toBeTruthy()

    const body = { sessionId: child.id, enabled: true }
    const request = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { method: 'POST', headers: { host: 'localhost' } })
    const response = { writeHead: vi.fn(), end: vi.fn() }
    await update!(request as never, response as never)
    expect(response.writeHead).toHaveBeenCalledWith(200, expect.anything())
    for (const agent of [child, nested, unmasked]) {
      expect(agent.ctx.tools.restrict).toHaveBeenCalledWith({ deny: [CONSULT_ADVISOR_TOOL_NAME] })
      expect(agent.release).not.toHaveBeenCalled()
      expect(isToolNameVisible(CONSULT_ADVISOR_TOOL_NAME, agent)).toBe(false)
      expect(guard!({ name: CONSULT_ADVISOR_TOOL_NAME, agent } as never)).toBeTruthy()
      expect(guard!({ name: 'write', agent } as never)).toBeUndefined()
      expect((await systemPrompt.assemble({ agent })).tools).toEqual([{ name: 'write' }])
    }
    expect(isToolVisible(tool!, main)).toBe(true)
    expect((await systemPrompt.assemble({ agent: main })).tools).toHaveLength(2)
    Object.assign(main.session, { requestHeader: () => ({ config: { provider: 'main-provider', model: 'Reviewer' } }) })
    expect(isToolVisible(tool!, main)).toBe(false)
    expect(guard!({ name: CONSULT_ADVISOR_TOOL_NAME, agent: main } as never)).toBeTruthy()
    Object.assign(main.session, { requestHeader: () => ({ config: { provider: 'main-provider', model: 'other-model' } }) })
    expect(isToolVisible(tool!, main)).toBe(true)
    expect(guard!({ name: CONSULT_ADVISOR_TOOL_NAME, agent: main } as never)).toBeUndefined()
  })

  it.each([
    { header: { origin: 'subagent' }, options: {} },
    { header: { delegationDepth: 2 }, options: {} },
    { header: {}, options: { subagentDepth: 1 } },
    { header: { agentPreset: 'dsh-tools-advisor' }, options: {} },
  ])('rejects direct subagent requests before reading the transcript or starting a consultation: %o', async ({ header, options }) => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-denied.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(() => ({ ...defaults(), enabled: true, selection: { provider: 'demo', model: 'reviewer' } }), file)
    const llm = { stream: vi.fn(), resolveModelInfo: vi.fn(async () => ({})) }
    const service = new AdvisorService(store, llm)
    const session = { id: 'child', header, deriveMessages: vi.fn(() => []) }
    const result = await service.consult({ question: 'Review' }, { session, options }, new AbortController().signal)
    expect(result.status).toBe('unavailable')
    expect(session.deriveMessages).not.toHaveBeenCalled()
    expect(llm.resolveModelInfo).not.toHaveBeenCalled()
    expect(llm.stream).not.toHaveBeenCalled()
    expect(await store.state(session.id)).toMatchObject({ activeConsultation: null, consultations: [] })
  })
})

describe('advisor state store', () => {
  it('starts off and keeps the switch local to one session', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(defaults, file)
    const initial = await store.state('session-a')
    expect(initial.enabled).toBe(false)
    expect(initial.selection).toBeNull()
    expect(initial.limits).toEqual({ timeoutMs: 540000, maxRetries: 1 })
    const updated = await store.update('session-a', { enabled: true })
    expect(updated.enabled).toBe(true)
    expect(updated.selection).toBeNull()
    const other = await store.state('session-b')
    expect(other.enabled).toBe(false)
    expect(other.selection).toBeNull()
  })

  it('ignores legacy per-session routes and parent routes while inheriting only the configured model', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-legacy.json`)
    files.push(file)
    await fs.writeFile(file, JSON.stringify({
      defaults: { enabled: true, recentRoute: { provider: 'demo', model: 'legacy-recent' } },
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
      () => ({ ...defaults(), selection: { provider: 'demo', model: 'configured-advisor' } }),
      file,
    )
    expect((await store.state('parent')).enabled).toBe(true)
    const child = await store.state('child')
    expect(child.enabled).toBe(false)
    expect(child.selection).toEqual({ provider: 'demo', model: 'configured-advisor' })
    await store.update('parent', { enabled: false })
    expect((await store.state('child')).enabled).toBe(false)
    expect((await store.state('child')).selection).toEqual({ provider: 'demo', model: 'configured-advisor' })
    expect((await store.state('parent')).selection).toEqual({ provider: 'demo', model: 'configured-advisor' })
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
    const configured = new AdvisorSelectionStore(
      () => ({ ...defaults(), selection: { provider: 'demo', model: 'reviewer', reasoningEffort: 'high' } }),
      file,
    )
    await configured.update('session-a', { enabled: true })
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
      resolveModelInfo: async () => ({ context: { contextWindow: 128_000 }, defaultMaxTokens: 4096, inputModalities: ['text', 'image'] }),
    }
    const service = new AdvisorService(configured, llm)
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
    expect(request?.messages[0]?.role).toBe('user')
    expect(JSON.stringify(request?.messages)).toContain('HUMAN USER MESSAGE')
    expect(JSON.stringify(request?.messages)).toContain(full)
    expect(result.status).toBe('ok')
    expect(result.advice).toContain('completion criteria')
    expect(request).not.toHaveProperty('maxTokens')
    expect(request).toMatchObject({ provider: 'demo', model: 'reviewer', reasoningEffort: 'high', purpose: 'advisor', tools: [] })
    expect(request?.system).toContain('You are a read-only advisor subagent')
    expect(request?.system).toContain('Output contract')
  })

  it('blocks an enabled consultation before resolving the model when main and advisor models match across providers', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-same-model.json`)
    files.push(file)
    const configured = new AdvisorSelectionStore(
      () => ({ ...defaults(), selection: { provider: 'advisor-provider', model: 'claude-sonnet-4-5' } }),
      file,
    )
    await configured.update('session-a', { enabled: true })
    const resolveModelInfo = vi.fn(async () => ({}))
    const stream = vi.fn()
    const service = new AdvisorService(configured, { resolveModelInfo, stream } as never)
    const deriveMessages = vi.fn(() => [])
    const result = await service.consult({ question: 'Review' }, {
      session: {
        id: 'session-a',
        requestHeader: () => ({ config: { provider: 'main-provider', model: 'Claude_4.5_Sonnet_20250929' } }),
        deriveMessages,
      },
    }, new AbortController().signal)
    expect(result).toMatchObject({ status: 'disabled', advice: '', detail: expect.stringContaining('同一模型') })
    const firstStep = await service.consult({ question: 'Review' }, {
      session: { id: 'session-a', deriveMessages },
      model: { current: () => ({ provider: 'main-provider', model: 'claude-sonnet-4.5' }) },
    }, new AbortController().signal)
    expect(firstStep.status).toBe('disabled')
    expect(resolveModelInfo).not.toHaveBeenCalled()
    expect(stream).not.toHaveBeenCalled()
    expect(deriveMessages).not.toHaveBeenCalled()
    const state = await configured.state('session-a')
    expect(state).toMatchObject({ enabled: true, activeConsultation: null, consultations: [] })
  })

  it('hides the advisor for a same-model selection and restores it when the main model changes', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-visibility.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(
      () => ({ ...defaults(), enabled: true, selection: { provider: 'advisor-provider', model: 'claude-sonnet-4-5' } }),
      file,
    )
    const visibility = createAdvisorVisibility(store)
    visibility.remember(await store.state('session-a'))
    let mainModel = 'gpt-4.1'
    const agent = {
      id: 'session-a',
      session: { id: 'session-a', header: {}, requestHeader: () => ({ config: { provider: 'main-provider', model: mainModel } }) },
      model: { current: () => ({ provider: 'main-provider', model: mainModel }) },
    }
    expect(visibility.isVisible(agent)).toBe(true)
    mainModel = 'claude-4.5-sonnet-20250929'
    expect(visibility.isBlockedBySameModel(agent)).toBe(true)
    expect(visibility.isVisible(agent)).toBe(false)
    mainModel = 'gpt-5.1'
    expect(visibility.isVisible(agent)).toBe(true)
  })

  it('uses the latest configured advisor model for model-conflict visibility', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-configured.json`)
    files.push(file)
    let configured = { provider: 'advisor-provider', model: 'claude-sonnet-4-5' }
    const store = new AdvisorSelectionStore(() => ({ ...defaults(), enabled: true, selection: configured }), file)
    const visibility = createAdvisorVisibility(store, () => configured)
    visibility.remember({ sessionId: 'session-a', enabled: true, selection: { provider: 'stale', model: 'gpt-4.1' } })
    const agent = {
      id: 'session-a',
      session: { id: 'session-a', header: {}, requestHeader: () => ({ config: { provider: 'main-provider', model: 'gpt-4.1' } }) },
      model: { current: () => ({ provider: 'main-provider', model: 'gpt-4.1' }) },
    }
    expect(visibility.isVisible(agent)).toBe(true)
    configured = { provider: 'other-provider', model: 'GPT-4.1' }
    expect(visibility.isBlockedBySameModel(agent)).toBe(true)
    expect(visibility.isVisible(agent)).toBe(false)
    configured = { provider: 'other-provider', model: 'gpt-5.1' }
    expect(visibility.isVisible(agent)).toBe(true)
  })

  it('uses the same summary on direct advisor retries without replaying the source transcript', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-direct.json`)
    files.push(file)
    const requests: GenerateOptions[] = []
    const configured = new AdvisorSelectionStore(
      () => ({ ...defaults(), selection: { provider: 'demo', model: 'reviewer' } }), file,
    )
    await configured.update('session-a', { enabled: true })
    const service = new AdvisorService(configured, {
      resolveModelInfo: async () => ({ context: { contextWindow: 160_000 } }),
      async *stream(options) {
        requests.push(options)
        if (requests.length === 2) throw Object.assign(new Error('Retry'), { status: 503 })
        const text = options.purpose === 'advisor-summary' ? 'Condensed notes' : 'Review complete'
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    })
    const long = '原始信息'.repeat(20_000)
    const session = {
      id: 'session-a', requestHeader: () => ({ config: { provider: 'demo', model: 'main' } }),
      deriveMessages: () => [createUserMessage({ content: [{ type: 'text', text: long }], source: { kind: 'user' } })],
    }
    const result = await service.consult({ question: 'Review' }, { session }, new AbortController().signal)
    expect(result.advice).toBe('Review complete')
    expect(requests.map(request => request.model)).toEqual(['main', 'reviewer', 'reviewer'])
    expect(JSON.stringify(requests[1]!.messages)).toContain('Condensed notes')
    expect(JSON.stringify(requests[1]!.messages)).not.toContain(long)
    expect(requests[2]!.messages).toEqual(requests[1]!.messages)
  })

  it('exposes a running consultation and keeps its completed record', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-history.json`)
    files.push(file)
    const store = new AdvisorSelectionStore(
      () => ({ ...defaults(), selection: { provider: 'demo', model: 'reviewer' } }), file,
    )
    await store.update('session-a', { enabled: true })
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

describe('async advisor tool contract', () => {
  it('calls concludeTurn immediately after a successful activation and not after a failure', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-${process.pid}-${Date.now()}-conclude.json`)
    files.push(file)
    let tool: ToolDefinition | undefined
    const ctx = {
      get: () => undefined,
      on: () => () => {},
      logger: { warn: vi.fn() },
      tools: { register(definition: ToolDefinition) { tool = definition; return () => {} }, guard: () => () => {} },
      systemPrompt: { assemble: async () => ({ tools: [] }) },
      webServer: { register: () => () => {} },
      llm: {},
    }
    const dispose = installAdvisor(ctx as never, { advisorDefaultEnabled: true, advisorProvider: 'demo', advisorModel: 'reviewer' }, file)
    const started = vi.spyOn(AdvisorService.prototype, 'startConsultation').mockResolvedValueOnce({ status: 'started', advice: '', activationId: 'activation-1' })
    const concludeTurn = vi.fn()
    const value = await tool!.execute({ question: 'Review this' }, { agent: undefined, signal: new AbortController().signal, concludeTurn } as never)
    expect(value).toMatchObject({ status: 'started', activationId: 'activation-1' })
    expect(concludeTurn).toHaveBeenCalledTimes(1)
    started.mockResolvedValueOnce({ status: 'unavailable', advice: '', detail: 'not started' })
    const secondConclude = vi.fn()
    await tool!.execute({ question: 'Review this' }, { agent: undefined, signal: new AbortController().signal, concludeTurn: secondConclude } as never)
    expect(secondConclude).not.toHaveBeenCalled()
    started.mockRestore()
    dispose()
  })
})
