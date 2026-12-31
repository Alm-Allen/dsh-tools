import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantMessage, createToolResultMessage, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AdvisorService } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'
import { AdvisorSubagentExecutor, advisorSubagentAllowedToolNames, advisorSubagentPresetDefinition, filterAdvisorSdk, filterAdvisorSdkTool, filterAdvisorSubagentTools, type AdvisorSubagentRuntime } from '../src/host/advisor/subagent.ts'
import { advisorSettlementChildIdOf, advisorSubagentToolRestriction, installAdvisorAssemblyToolFilter, withoutAdvisorSettlementMessages } from '../src/host/advisor/index.ts'
import { AdvisorInjectionStore } from '../src/host/advisor/context-injection-store.ts'
import { projectAdvisorTranscript } from '../src/host/advisor/transcript.ts'
import { installReasoningSeed, type ReasoningSeedStreamListener } from '../src/host/seed/reasoning-seed.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

function defaults(): AdvisorDefaults {
  return { selection: null, timeoutMs: 540000, maxRetries: 1 }
}

function subagentHost() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const children: Array<Record<string, unknown>> = []
  const starts: Array<Record<string, unknown>> = []
  const sent: Array<{ targetId: string; content: unknown; }> = []
  const selected: unknown[] = []
  const selectedWhilePreset: boolean[] = []
  const presetRegistrations: Array<Record<string, unknown>> = []
  let presetActive = false
  const presetRegistry = {
    register: async (definition: Record<string, unknown>) => {
      if (presetActive) throw new Error('duplicate preset')
      presetActive = true
      presetRegistrations.push(definition)
      return async () => { presetActive = false }
    },
  }
  const runtime: AdvisorSubagentRuntime = {
    listDescendants: async () => children,
    startActivation: async (spec) => {
      starts.push(spec)
      const childId = String(spec['childId'])
      children.push({ kind: 'child', id: childId, parentId: 'session-a', depth: 1, name: 'advisor', label: '顾问', mode: 'continuable', activity: 'inactive' })
      return { childId, name: 'advisor', result: Promise.resolve({ output: [{ type: 'text', text: 'Review the failing assertion.' }], stopReason: 'completed' }) }
    },
    sendMessage: async (_sender, targetId, content) => {
      sent.push({ targetId, content })
      queueMicrotask(() => { for (const listener of listeners.get('subagent/end') ?? []) listener({ id: targetId, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'Consider the empty-input case.' }] }) })
      return 'message-id'
    },
    selectModel: async (...args) => {
      selected.push(args)
      selectedWhilePreset.push(presetActive)
      if (!presetActive) throw new Error('subagent is unavailable without its temporary preset')
      return undefined
    },
  }
  const ctx = {
    get: (name: string) => name === 'subagents' ? runtime : name === 'agentPresets' ? presetRegistry : undefined,
    on: (name: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener); listeners.set(name, set)
      return () => set.delete(listener)
    },
  }
  return { ctx, runtime, starts, sent, selected, selectedWhilePreset, children, presetRegistrations, presetActive: () => presetActive }
}

function fakeLlm() {
  const stream = vi.fn((_options: GenerateOptions) => (async function* (): AsyncIterable<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'Partial draft' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Verified summary.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })())
  const resolveModelInfo = vi.fn(async (_provider: string, _model: string) => ({
    context: { contextWindow: 200_000 }, defaultMaxTokens: 8192, inputModalities: ['text'],
  }))
  return { llm: { stream, resolveModelInfo }, stream }
}

function human(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function checkpoint(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'compact-checkpoint', compactionId: 'native' } as never })
}

async function makeService(suffix: string) {
  const file = path.join(os.tmpdir(), `dsh-tools-advisor-subagent-${process.pid}-${Date.now()}-${suffix}.json`)
  files.push(file)
  const store = new AdvisorSelectionStore(defaults, file)
  const storeWithModel = new AdvisorSelectionStore(
    () => ({ ...defaults(), selection: { provider: 'demo', model: 'reviewer', reasoningEffort: 'high' } }), file,
  )
  await storeWithModel.update('session-a', { enabled: true })
  const host = subagentHost()
  const fake = fakeLlm()
  const service = new AdvisorService(storeWithModel, fake.llm, () => 'en', new AdvisorSubagentExecutor(host.ctx as never))
  const messages = [
    createUserMessage({ content: [{ type: 'text', text: 'Implement the feature' }], source: { kind: 'user' } }),
    createAssistantMessage({ content: [{ type: 'text', text: 'I will inspect the files.' }, { type: 'tool-call', id: 'call-1' as never, name: 'read', arguments: '{}' }], source: { provider: 'demo', model: 'main' } }),
    createToolResultMessage({ callId: 'call-1' as never, content: [{ type: 'text', text: 'file body' }], isError: false }),
  ]
  const agent = { id: 'session-a', session: {
    id: 'session-a', deriveMessages: () => messages, requestHeader: () => ({ config: { provider: 'demo', model: 'main' } }),
  } }
  return { service, store: storeWithModel, host, fake, agent, messages }
}

describe('advisor subagent preset', () => {
  it('keeps the preset private and builds the approved tool set in code', async () => {
    const definition = advisorSubagentPresetDefinition() as {
      id: string
      plugins: Array<{ id: string; name: string; group?: boolean; isolate?: Record<string, boolean>; config?: unknown }>
    }
    expect(definition.id).toBe('dsh-tools-advisor')
    expect(definition).toMatchObject({ availability: 'hidden' })
    const byId = new Map(definition.plugins.map((plugin) => [plugin.id, plugin]))
    expect(byId.get('tool-fs-search')?.config).toMatchObject({ sampleOverCapGlobResults: false })
    expect(byId.get('tool-fs')?.config).toMatchObject({ applyPatch: true, write: false, edit: false })
    expect(byId.get('tool-registry-ptc')?.name).toBe('@deepseek-ai/dsh-tool-registry-ptc')
    expect(byId.get('tool-bash')?.config).toEqual({ enableRunInBackground: false })
    expect(byId.get('tool-pwsh')?.config).toEqual({ enableRunInBackground: false })
    const persona = byId.get('persona')?.config as { prefix: string; complete?: boolean }
    expect(persona.complete).not.toBe(true)
    expect(persona.prefix).toContain('You are a read-only advisor subagent')
    for (const token of ['run_code', 'Promise.all', 'await', 'inspect', 'tools.bash', 'tools.pwsh']) {
      expect(persona.prefix).toContain(token)
    }
    const compaction = byId.get('compaction')
    expect(compaction).toMatchObject({
      name: 'cordis:group', group: true, isolate: { compaction: true, toolResultPruner: true },
    })
    const compactionPlugins = compaction?.config as Array<{ id: string; name: string; config?: Record<string, unknown> }>
    expect(compactionPlugins.map((plugin) => [plugin.id, plugin.name])).toEqual([
      ['compaction-basic', '@deepseek-ai/dsh-compaction-basic'],
      ['command-compact', '@deepseek-ai/dsh-command-compact'],
      ['tool-result-pruner', '@deepseek-ai/dsh-compaction-tool-result-pruner'],
    ])
    expect(compactionPlugins[0]?.config).toEqual({ auto: true })
    expect(compactionPlugins[1]?.config).toBeUndefined()
    expect(compactionPlugins[2]?.config).toEqual({ thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
    expect(advisorSubagentAllowedToolNames('win32')).toEqual(['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'apply_patch', 'pwsh'])
    expect(advisorSubagentAllowedToolNames('linux')).toContain('bash')
    expect(advisorSubagentAllowedToolNames('win32')).not.toContain('consult_advisor')
    const direct = [{ name: 'run_code' }, { name: 'read' }, { name: 'cua_run_code' }, { name: 'consult_advisor' }]
    expect(filterAdvisorSubagentTools(direct)).toEqual([{ name: 'run_code' }])
    const patch = await fs.readFile(path.join(process.cwd(), 'cordis.patch.yml'), 'utf8')
    expect(patch).not.toContain('dsh-tools-advisor')
  })
  it('applies an allow-only tool restriction to the advisor child scope', () => {
    const restrict = vi.fn(() => () => undefined)
    const advisor = { id: 'advisor-child', session: { header: { agentPreset: 'dsh-tools-advisor' } }, ctx: { tools: { restrict } } }
    const release = advisorSubagentToolRestriction(advisor)
    expect(release).toEqual(expect.any(Function))
    expect(restrict).toHaveBeenCalledWith({ allow: [...advisorSubagentAllowedToolNames()] })
    expect(advisorSubagentToolRestriction({ session: { header: {} } })).toBeUndefined()
  })
  it('filters every non-allowlisted tool from the completed advisor assembly', async () => {
    const service = { assemble: async (_context?: { agent?: unknown }) => ({ tools: [{ name: 'run_code' }, { name: 'read' }, { name: 'cua_run_code' }, { name: 'timeline_tasks' }], sections: [], contexts: [], variables: {} }) }
    const dispose = installAdvisorAssemblyToolFilter({ systemPrompt: service } as never, () => true)
    const assembly = await service.assemble({ agent: {} })
    expect(assembly.tools.map((tool) => tool.name)).toEqual(['run_code'])
    dispose()
  })
  it('hides the advisor from the main assembly only while the step model matches', async () => {
    const service = { assemble: async (_context?: { agent?: unknown; modelSelection?: { readonly model?: string } }) => ({
      tools: [{ name: 'read' }, { name: 'consult_advisor' }], sections: [], contexts: [], variables: {},
    }) }
    const seen: string[] = []
    const dispose = installAdvisorAssemblyToolFilter({ systemPrompt: service } as never, () => false, (_agent, modelSelection) => {
      const model = typeof modelSelection?.model === 'string' ? modelSelection.model : ''
      seen.push(model)
      return model === 'claude-sonnet-4-5'
    })
    const main = { session: { header: {} } }
    const blocked = await service.assemble({ agent: main, modelSelection: { model: 'claude-sonnet-4-5' } })
    expect(blocked.tools.map((tool) => tool.name)).toEqual(['read'])
    const allowed = await service.assemble({ agent: main, modelSelection: { model: 'gpt-5.1' } })
    expect(allowed.tools.map((tool) => tool.name)).toEqual(['read', 'consult_advisor'])
    expect(seen).toEqual(['claude-sonnet-4-5', 'gpt-5.1'])
    dispose()
  })
})

describe('advisor SDK visibility', () => {
  it('removes whole RC.1 sections with or without descriptions and verifies the actual binding', () => {
    const read = 'Available `run_code` tool `read`:\n\nRead\n```ts\ntools.read: (args: {\n  write?: boolean;\n}) => Promise<string>\n```'
    const hidden = 'Available `run_code` tool `custom-tool`:\n```ts\ntools["custom-tool"]: (args: {}) => Promise<string>\n```'
    const alias = read.replace('tools.read', 'tools[" read "]')
    const sdk = ['Intro', hidden, read, alias, 'End'].join('\n\n')
    expect(filterAdvisorSdk(sdk, ['read'])).toBe(['Intro', read, 'End'].join('\n\n'))
    expect(filterAdvisorSdk(sdk, [])).toBe('Intro\n\nEnd')
  })

  it('keeps the native Bash example only when the child can use Bash', () => {
    const sdk = 'Intro. When no separate `bash` schema is supplied, invoke a declared `bash` binding inside `run_code`:\n\n`run_code({ code: "inspect(await tools.bash({ command: \'pwd\' }))", description: "Show current directory" })`'
    expect(filterAdvisorSdk(sdk, ['pwsh'])).toBe('Intro.')
    expect(filterAdvisorSdk(sdk, ['bash'])).toBe(sdk)
  })

  it('hides only the advisor declaration from the main PTC SDK', () => {
    const read = 'Available `run_code` tool `read`:\n\nRead\n```ts\ntools.read: (args: {}) => Promise<string>\n```'
    const advisor = 'Available `run_code` tool `consult_advisor`:\n\nAsk\n```ts\ntools.consult_advisor: (args: {}) => Promise<string>\n```'
    const sdk = ['Intro', advisor, read, 'End'].join('\n\n')
    expect(filterAdvisorSdkTool(sdk, 'consult_advisor')).toBe(['Intro', read, 'End'].join('\n\n'))
  })
})

describe('advisor transcript projection', () => {
  it('drops only the parent system prompt and reasoning blocks', () => {
    const messages = [
      { role: 'system', content: [{ type: 'text', text: 'PTC secrets and the 150k run_code SDK' }], source: { kind: 'system-prompt' } },
      createUserMessage({ content: [{ type: 'text', text: 'Review this' }], source: { kind: 'user' } }),
      createAssistantMessage({ content: [{ type: 'reasoning', text: 'PRIVATE REASONING' }, { type: 'text', text: 'Visible answer' }, { type: 'tool-call', id: 'call-1' as never, name: 'read', arguments: '{}' }], source: { provider: 'demo', model: 'main' } }),
      createToolResultMessage({ callId: 'call-1' as never, content: [{ type: 'text', text: 'file body' }], isError: false }),
    ] as never
    const transcript = projectAdvisorTranscript(messages, { includeImages: true })
    const serialized = JSON.stringify(transcript)
    expect(serialized).not.toContain('PTC secrets')
    expect(serialized).not.toContain('PRIVATE REASONING')
    expect(serialized).toContain('Visible answer')
    expect(serialized).toContain('file body')
    expect(transcript.messages.some((message) => message.content.some((block) => block.type === 'reasoning'))).toBe(false)
    expect(Object.hasOwn(transcript, 'sourceSystem')).toBe(false)
  })

  it('projects only previously unsent messages while accepting results for already sent tool calls', () => {
    const user = createUserMessage({ content: [{ type: 'text', text: 'Review this' }], source: { kind: 'user' } })
    const assistant = createAssistantMessage({
      content: [{ type: 'text', text: 'OLD CONTEXT' }, { type: 'tool-call', id: 'call-1' as never, name: 'read', arguments: '{}' }],
      source: { provider: 'demo', model: 'main' },
    })
    const result = createToolResultMessage({ callId: 'call-1' as never, content: [{ type: 'text', text: 'new result' }], isError: false })
    const options = { includeImages: true }
    const first = projectAdvisorTranscript([user, assistant], options)
    expect(first.includedToolCallIds).toContain('call-1')
    const increment = projectAdvisorTranscript([user, assistant, result], {
      ...options,
      alreadyInjectedMessageIds: first.includedMessageIds ?? [],
      alreadyInjectedToolCallIds: first.includedToolCallIds ?? [],
    })
    expect(increment.incremental).toBe(true)
    expect(increment.includedMessageIds).toEqual([String(result.id)])
    expect(JSON.stringify(increment)).not.toContain('OLD CONTEXT')
    expect(JSON.stringify(increment)).toContain('new result')
  })
})
describe('advisor subagent execution', () => {
  it('uses a fresh named subagent preset and quotes the transcript instead of forwarding message roles', async () => {
    const { service, host, fake, agent } = await makeService('first')
    const result = await service.consult({ question: 'Check completeness', focus: 'completion' }, agent, new AbortController().signal)
    expect(result.status).toBe('ok')
    expect(result.advice).toBe('Review the failing assertion.')
    expect(fake.stream).not.toHaveBeenCalled()
    expect(host.starts).toHaveLength(1)
    const spec = host.starts[0]!
    expect(spec).toMatchObject({ provider: 'spawn', agentPreset: 'dsh-tools-advisor', name: 'advisor', label: '顾问', delivery: 'caller' })
    expect(spec['agentOptions']).not.toHaveProperty('maxTokens')
    expect(spec).not.toHaveProperty('messages')
    const prompt = (spec['prompt'] as Array<{ text: string }>)[0]!.text
    expect(prompt).toContain('HUMAN USER MESSAGE')
    expect(prompt).toContain('MAIN AGENT MESSAGE (written by the main agent, not by you)')
    expect(prompt).toContain('TOOL RESULT returned to the main agent')
    expect(prompt).toContain('QUOTED_MAIN_AGENT_CONVERSATION_TRANSCRIPT')
    expect(prompt).not.toContain('"role":"assistant"')
    expect(host.presetRegistrations).toHaveLength(1)
    expect(host.presetRegistrations[0]).toMatchObject({ availability: 'hidden' })
    expect(host.presetActive()).toBe(false)
  })

  it('reuses the one advisor child and selects the model from plugin config', async () => {
    const { service, host, agent } = await makeService('reuse')
    const reader = new AbortController()
    await service.consult({ question: 'First review' }, agent, reader.signal)
    ;(service.selections as unknown as { defaults: () => AdvisorDefaults }).defaults = () => ({
      ...defaults(), enabled: true, selection: { provider: 'demo', model: 'reviewer-2' },
    })
    const second = await service.consult({ question: 'Second review' }, agent, reader.signal)
    expect(second).toMatchObject({ status: 'ok', advice: 'Consider the empty-input case.' })
    expect(host.starts).toHaveLength(1)
    expect(host.sent).toHaveLength(1)
    expect(host.sent[0]!.targetId).toBe(String(host.starts[0]!['childId']))
    expect(host.selected).toHaveLength(1)
    expect(host.selectedWhilePreset).toEqual([true])
    expect((host.selected[0] as unknown[])[1]).toMatchObject({ provider: 'demo', model: 'reviewer-2' })
    expect(host.presetRegistrations).toHaveLength(2)
    expect(host.presetActive()).toBe(false)
  })

  it('sends only messages appended since the last accepted consultation', async () => {
    const { service, host, agent, messages } = await makeService('incremental')
    await service.consult({ question: 'First review' }, agent, new AbortController().signal)
    expect((host.starts[0]!['prompt'] as Array<{ text: string }>)[0]!.text).toContain('Implement the feature')

    messages.push(createAssistantMessage({
      content: [{ type: 'text', text: 'NEW-EVIDENCE: the parser now regresses.' }],
      source: { provider: 'demo', model: 'main' },
    }))
    await service.consult({ question: 'Second review' }, agent, new AbortController().signal)
    const secondText = (host.sent[0]!.content as Array<{ text: string }>)[0]!.text
    expect(secondText).toContain('INCREMENTAL_UPDATE_OF_MAIN_AGENT_CONVERSATION_TRANSCRIPT')
    expect(secondText).toContain('NEW-EVIDENCE')
    expect(secondText).not.toContain('Implement the feature')
    expect(secondText).not.toContain('file body')

    await service.consult({ question: 'Third review' }, agent, new AbortController().signal)
    const thirdText = (host.sent[1]!.content as Array<{ text: string }>)[0]!.text
    expect(thirdText).toContain('No new main-agent conversation messages')
    expect(thirdText).not.toContain('NEW-EVIDENCE')
    expect(host.starts).toHaveLength(1)
  })

  it('keeps under-budget evidence, tools and middle turns intact even after replacing the child', async () => {
    const { service, host, agent, messages } = await makeService('full-text')
    const longText = '完整正文'.repeat(7_500)
    const evidence = `source ${longText} end`
    const signal = new AbortController().signal
    await service.consult({ question: 'First', evidence }, agent, signal)
    expect(JSON.stringify(host.starts[0]!['prompt'])).toContain(evidence)
    messages.push(
      createAssistantMessage({ content: [{ type: 'tool-call', id: 'long' as never, name: 'read', arguments: '{}' }], source: { provider: 'demo', model: 'main' } }),
      createToolResultMessage({ callId: 'long' as never, content: [{ type: 'text', text: `tool ${longText}` }], isError: false }),
      createUserMessage({ content: [{ type: 'text', text: `middle ${longText}` }], source: { kind: 'user' } }),
      createUserMessage({ content: [{ type: 'text', text: 'Last' }], source: { kind: 'user' } }),
    )
    await service.consult({ question: 'Second' }, agent, signal)
    host.children.length = 0
    await service.consult({ question: 'Fresh child' }, agent, signal)
    const fresh = JSON.stringify(host.starts[1]!['prompt'])
    expect(fresh).toContain('Implement the feature')
    for (const prompt of [JSON.stringify(host.sent[0]!.content), fresh]) {
      expect(prompt).toContain(`tool ${longText}`)
      expect(prompt).toContain(`middle ${longText}`)
      expect(prompt).toContain('Last')
    }
  })

  it('counts projected tokens, keeping exactly 70,000 and summarizing only above the threshold', async () => {
    const { service, host, fake, agent, messages } = await makeService('boundary')
    const signal = new AbortController().signal
    const full = 'x'.repeat(70_000 * 4 - '[1] HUMAN USER MESSAGE\n\n'.length)
    messages.splice(0, messages.length, human(full))
    await service.consult({ question: 'At boundary' }, agent, signal)
    expect(fake.stream).not.toHaveBeenCalled()
    expect(JSON.stringify(host.starts[0]!['prompt'])).toContain(full)
    messages.push(human(full + '!'))
    await service.consult({ question: 'Above boundary' }, agent, signal)
    expect(fake.stream).toHaveBeenCalledTimes(1)
    expect(fake.stream.mock.calls[0]![0]).toMatchObject({ provider: 'demo', model: 'main', purpose: 'advisor-summary' })
    const delivery = JSON.stringify(host.sent[0]!.content)
    expect(delivery).toContain('Verified summary.')
    expect(delivery).not.toContain('Partial draft')
    expect(delivery).not.toContain(full)
  })

  it('replays the main-session request prefix for cache reuse without mutating main history', async () => {
    const { service, fake, agent, messages } = await makeService('prefix-cache')
    messages.unshift({ role: 'system', content: [{ type: 'text', text: 'MAIN-SYSTEM-PREFIX' }], source: { kind: 'system-prompt' } } as never)
    messages.push(human('字'.repeat(71_000)))
    const tools = [{ name: 'read', description: 'Read files', parameters: {} }] as never
    const toolHistory = { tools: [], updates: [] } as never
    const before = JSON.stringify(messages)
    const session = { ...agent.session, requestHeader: () => ({ config: { provider: 'demo', model: 'main', reasoningEffort: 'high' }, tools }), toolHistory: () => toolHistory }
    const result = await service.consult({ question: 'Review' }, { ...agent, session }, new AbortController().signal)
    expect(result.status).toBe('ok')
    const request = fake.stream.mock.calls[0]![0]
    expect(request).toMatchObject({ provider: 'demo', model: 'main', purpose: 'advisor-summary' })
    expect(request.sessionId).toBeUndefined()
    expect(request.tools).toEqual(tools)
    expect(request.toolHistory).toBe(toolHistory)
    expect(request.reasoningEffort).toBe('high')
    expect(request.system).toBeUndefined()
    expect(request.messages.slice(0, messages.length)).toEqual(messages)
    expect(request.messages).toHaveLength(messages.length + 1)
    expect(JSON.stringify(request.messages.at(-1)!.content)).toContain('Summarize the main-agent conversation above')
    expect(JSON.stringify(messages)).toBe(before)
  })

  it('回放保留主请求前缀，末轮未配对的调用和已有结果只作为引用', async () => {
    const { service, host, fake, agent, messages } = await makeService('pending-tools')
    messages.push(human('字'.repeat(71_000)))
    const prefix = [...messages]
    messages.push(createAssistantMessage({
      source: { provider: 'demo', model: 'main' },
      content: [
        { type: 'reasoning', text: 'PRIVATE-TAIL' },
        { type: 'text', text: 'Check the test failure' },
        { type: 'tool-call', id: 'done' as never, name: 'read', arguments: '{}' },
        { type: 'tool-call', id: 'pending' as never, name: 'run_code', arguments: '{}' },
      ],
    }), createToolResultMessage({ callId: 'done' as never, content: [{ type: 'text', text: 'test output' }], isError: false }))
    const before = JSON.stringify(messages)
    const result = await service.startConsultation({ question: 'Review' }, agent, new AbortController().signal)
    expect(result.status).toBe('started')
    expect(fake.stream).toHaveBeenCalledOnce()
    const request = fake.stream.mock.calls[0]![0]
    expect(request.sessionId).toBeUndefined()
    expect(request.system).toBeUndefined()
    expect(request.messages).toHaveLength(prefix.length + 1)
    prefix.forEach((message, index) => expect(request.messages[index]).toBe(message))
    const tail = request.messages.at(-1)!
    expect(tail.role).toBe('user')
    const text = JSON.stringify(tail.content)
    expect(text).toContain('Check the test failure')
    expect(text).toContain('[tool call run_code]')
    expect(text).toContain('test output')
    expect(text).not.toContain('PRIVATE-TAIL')
    expect(JSON.stringify(messages)).toBe(before)
    expect(host.starts).toHaveLength(1)
    await vi.waitFor(async () => expect((await service.selections.state('session-a')).activeConsultation).toBeNull())
  })

  it('回放沿用主请求实际插入的精简思考示范，分段摘要不带示范', async () => {
    const { service, fake, agent, messages } = await makeService('seeded-replay')
    messages.push(human('字'.repeat(71_000)))
    const tools = [{ name: 'read', description: 'Read files', parameters: {} }]
    const session = { ...agent.session, requestHeader: () => ({ ...agent.session.requestHeader(), tools }) }
    const mainRequest = Object.freeze({ provider: 'demo', model: 'main', tools, messages: [...messages], sessionId: 'session-a' })
    let seed!: ReasoningSeedStreamListener
    const stream = vi.fn(async function* (_request: unknown) { yield { type: 'finish' } })
    const dispose = installReasoningSeed({
      on: (_event, listener) => { seed = listener; return () => undefined },
      get: () => ({ stream }),
    }, { enabled: () => true })
    for await (const _chunk of seed(mainRequest, async function* () { throw new Error('Expected seeded request') })) { /* consume */ }
    dispose()
    const seeded = stream.mock.calls[0]![0] as GenerateOptions
    expect(seeded.messages.length).toBeGreaterThan(messages.length)
    messages.push(createAssistantMessage({
      source: { provider: 'demo', model: 'main' },
      content: [{ type: 'tool-call', id: 'pending' as never, name: 'run_code', arguments: '{}' }],
    }))
    fake.stream.mockImplementationOnce(async function* () { yield { type: 'finish', reason: { kind: 'max-tokens' } } })
    const result = await service.consult({ question: 'Review' }, { ...agent, session }, new AbortController().signal)
    expect(result.status).toBe('ok')
    expect(fake.stream.mock.calls[0]![0].messages.slice(0, -1)).toEqual(seeded.messages)
    expect(fake.stream.mock.calls[1]![0].messages).toHaveLength(1)
    expect(JSON.stringify(messages)).not.toContain('Practice round')
  })

  it('分段仍被判超窗时只缩小未完成的部分，不重发已成功的段落', async () => {
    const { service, fake, agent, host, messages } = await makeService('resize-part')
    fake.llm.resolveModelInfo.mockImplementation(async (_provider, model) => ({
      context: { contextWindow: model === 'main' ? 50_000 : 200_000 }, defaultMaxTokens: 4096, inputModalities: ['text'],
    }))
    const large = '💡'.repeat(40_000)
    messages.splice(0, messages.length, human(large))
    fake.stream.mockImplementationOnce(async function* () {
      yield { type: 'text-delta', index: 0, text: 'first segment' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }).mockImplementationOnce(async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'over' } } }
    })
    const result = await service.consult({ question: 'Review' }, agent, new AbortController().signal)
    expect(result.status).toBe('ok')
    const parts = fake.stream.mock.calls.map(([request]) => {
      const block = request.messages[0]!.content[0]!
      if (block.type !== 'text') throw new Error('Expected text')
      expect(block.text.isWellFormed()).toBe(true)
      return block.text
    })
    expect(parts.length).toBeGreaterThan(3)
    expect(parts.slice(2).join('')).toBe(parts[1])
    expect(parts[0] + parts[1]!).toContain(large)
    const sent = JSON.stringify(host.starts[0]!['prompt'])
    expect(sent.match(/first segment/g)).toHaveLength(1)
    expect(sent).not.toContain('partial')
  })

  it.each([['AUTH', 1], ['RATE_LIMIT', 1], ['CONTEXT_WINDOW_EXCEEDED', 4]] as const)('摘要持续失败时限制请求次数并保留未投递内容（%s）', async (code, attempts) => {
    const { service, host, fake, agent, messages } = await makeService(`limit-${code}`)
    messages.push(human('字'.repeat(71_000)))
    const stream = fake.stream.getMockImplementation()!
    fake.stream.mockImplementation(async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code, message: 'sensitive provider details' } } }
    })
    const signal = new AbortController().signal
    const result = await service.startConsultation({ question: 'Review' }, agent, signal)
    expect(result.status).toBe('unavailable')
    expect(result.detail).not.toContain('sensitive provider details')
    expect(fake.stream).toHaveBeenCalledTimes(attempts)
    expect(host.starts).toHaveLength(0)
    fake.stream.mockImplementation(stream)
    await service.consult({ question: 'Retry' }, agent, signal)
    expect(fake.stream.mock.calls.at(-1)![0].messages.slice(0, -1)).toEqual(messages)
    expect(host.starts).toHaveLength(1)
  })

  it('取消异步咨询时不启动分段摘要或顾问', async () => {
    const { service, host, fake, agent, messages } = await makeService('abort-start')
    const controller = new AbortController()
    messages.push(human('字'.repeat(71_000)))
    fake.stream.mockImplementationOnce(async function* () {
      controller.abort()
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const result = await service.startConsultation({ question: 'Cancel' }, agent, controller.signal)
    expect(result.status).toBe('cancelled')
    expect(fake.stream).toHaveBeenCalledOnce()
    expect(host.starts).toHaveLength(0)
  })

  it('工具声明挤占窗口时跳过回放，不向分段摘要发送工具', async () => {
    const { service, fake, agent, messages } = await makeService('tool-budget')
    messages.push(human('字'.repeat(71_000)))
    const tools = [{ name: 'read', description: '字'.repeat(125_000), parameters: {} }]
    const session = { ...agent.session, requestHeader: () => ({ ...agent.session.requestHeader(), tools }) }
    const result = await service.consult({ question: 'Review' }, { ...agent, session }, new AbortController().signal)
    expect(result.status).toBe('ok')
    expect(fake.stream).toHaveBeenCalledOnce()
    const request = fake.stream.mock.calls[0]![0]
    expect(request.tools?.length).toBe(0)
    expect(request.messages).toHaveLength(1)
    expect(request.system).toContain('Summarize quoted')
  })

  it.each(['error', 'throw', 'max-tokens', 'tool-calls', 'empty', 'oversized'] as const)('回放失败（%s）后仅用未发送的可见增量生成摘要', async failure => {
    const { service, host, fake, agent, messages } = await makeService(`fallback-${failure}`)
    const signal = new AbortController().signal
    await service.consult({ question: 'Start' }, agent, signal)
    const big = '新增信息'.repeat(18_000)
    messages.push(human('Keep this instruction'), createAssistantMessage({
      content: [{ type: 'reasoning', text: 'PRIVATE' }, { type: 'text', text: big }],
      source: { provider: 'demo', model: 'main' },
    }))
    fake.stream.mockImplementationOnce(async function* () {
      if (failure === 'throw') throw new Error('sensitive provider details')
      if (failure === 'oversized') yield { type: 'text-delta', index: 0, text: big }
      if (failure === 'error') {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'sensitive provider details' } } }
        return
      }
      if (failure === 'max-tokens' || failure === 'tool-calls') {
        yield { type: 'text-delta', index: 0, text: 'incomplete' }
        yield { type: 'finish', reason: { kind: failure } }
        return
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const result = await service.startConsultation({ question: 'Check', evidence: 'Decisive evidence' }, agent, signal)
    expect(result.status).toBe('started')
    expect(fake.stream).toHaveBeenCalledTimes(2)
    const [replay, fallback] = fake.stream.mock.calls.map(([request]) => request)
    expect(replay!.messages.slice(0, -1)).toEqual(messages)
    expect(fallback).toMatchObject({ model: 'main', purpose: 'advisor-summary', tools: [] })
    expect(fallback!.sessionId).toBeUndefined()
    expect(fallback!.toolHistory).toBeUndefined()
    const material = JSON.stringify(fallback!.messages)
    expect(material).toContain(big)
    expect(material).not.toMatch(/PRIVATE|file body|Decisive evidence|Keep this instruction/)
    expect(host.sent).toHaveLength(1)
    const delivery = JSON.stringify(host.sent[0]!.content)
    expect(delivery).toContain('Verified summary.')
    expect(delivery).toContain('Keep this instruction')
    expect(delivery).toContain('Decisive evidence')
    expect(delivery).not.toMatch(/sensitive provider details|incomplete|新增信息/)
    await vi.waitFor(async () => expect((await service.selections.state('session-a')).activeConsultation).toBeNull())
    await service.consult({ question: 'Again' }, agent, signal)
    expect(fake.stream).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(host.sent[1]!.content)).not.toContain('Verified summary.')
  })

  it('reuses the main checkpoint, summarizes only pending quotes and accepts a late tool result once', async () => {
    const { service, host, fake, agent, messages } = await makeService('compacted')
    const signal = new AbortController().signal
    const big = '工具结果'.repeat(18_000)
    messages.splice(0, messages.length, checkpoint('Native checkpoint'), human('Retained tail'), human('Keep this instruction verbatim'),
      createAssistantMessage({
        content: [{ type: 'reasoning', text: 'PRIVATE' }, { type: 'text', text: big }, { type: 'tool-call', id: 'later' as never, name: 'read', arguments: '{}' }],
        source: { provider: 'demo', model: 'main' },
      }),
    )
    const original = JSON.stringify(messages)
    await service.consult({ question: 'Inspect this', evidence: 'Decisive evidence' }, agent, signal)
    expect(fake.stream).toHaveBeenCalledTimes(1)
    const material = JSON.stringify(fake.stream.mock.calls[0]![0].messages)
    expect(fake.stream.mock.calls[0]![0].messages.slice(0, -1)).toEqual(messages.slice(0, -1))
    expect(material).toContain('Retained tail')
    expect(material).toContain(big)
    expect(material).toContain('Native checkpoint')
    expect(material).not.toContain('PRIVATE')
    expect(material).not.toContain('Decisive evidence')
    const first = JSON.stringify(host.starts[0]!['prompt'])
    expect(first).toContain('Native checkpoint')
    expect(first).toContain('Verified summary.')
    expect(first).toContain('Keep this instruction verbatim')
    expect(first).toContain('Inspect this')
    expect(first).toContain('Decisive evidence')
    expect(first).not.toContain(big)
    expect(JSON.stringify(messages)).toBe(original)
    messages.push(createToolResultMessage({ callId: 'later' as never, content: [{ type: 'text', text: 'late result' }], isError: false }))
    await service.consult({ question: 'Again' }, agent, signal)
    const second = JSON.stringify(host.sent[0]!.content)
    expect(second).toContain('late result')
    expect(second).not.toContain('Native checkpoint')
    expect(second).not.toContain('Verified summary.')
    await service.consult({ question: 'Again' }, agent, signal)
    expect(JSON.stringify(host.sent[1]!.content)).not.toContain('late result')
    expect(fake.stream).toHaveBeenCalledTimes(1)
    host.children.length = 0
    await service.consult({ question: 'Fresh' }, agent, signal)
    expect(fake.stream).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(host.starts[1]!['prompt'])).toContain('Native checkpoint')
  })

  it('skips only fully delivered checkpoint sources and keeps a still unseen tail', async () => {
    const { service, host, fake, agent, messages } = await makeService('sources')
    const signal = new AbortController().signal
    const known = human('Previously delivered')
    const unknown = human('Not yet delivered')
    const first = checkpoint('All covered')
    const second = checkpoint('Partial coverage')
    const readEvents = vi.fn(async () => [
      { type: 'user/message', data: known, surfaceOp: 'append' },
      { type: 'user/message', data: unknown, surfaceOp: 'append' },
      { type: 'user/message', data: first, surfaceOp: { op: 'replace' }, sourceEventSeqs: [0] },
      { type: 'user/message', data: second, surfaceOp: { op: 'replace' }, sourceEventSeqs: [2, 1] },
    ])
    const parent = { ...agent, session: { ...agent.session, readEvents } }
    messages.splice(0, messages.length, known)
    await service.consult({ question: 'First' }, parent, signal)
    messages.splice(0, 1, first, human('Unsent tail'))
    await service.consult({ question: 'Second' }, parent, signal)
    expect(JSON.stringify(host.sent[0]!.content)).not.toContain('All covered')
    expect(JSON.stringify(host.sent[0]!.content)).toContain('Unsent tail')
    messages.splice(0, 1, second)
    await service.consult({ question: 'Third' }, parent, signal)
    expect(JSON.stringify(host.sent[1]!.content)).toContain('Partial coverage')
    expect(JSON.stringify(host.sent[1]!.content)).not.toContain('Unsent tail')
    await service.consult({ question: 'Fourth' }, parent, signal)
    expect(readEvents).toHaveBeenCalledTimes(2)
    expect(fake.stream).not.toHaveBeenCalled()
  })

  it('splits an oversized message to fit the main model without splitting Unicode pairs', async () => {
    const { service, host, fake, agent, messages } = await makeService('chunks')
    fake.llm.resolveModelInfo.mockImplementation(async (_provider, model) => ({
      context: { contextWindow: model === 'main' ? 32_000 : 200_000 }, defaultMaxTokens: 4096, inputModalities: ['text'],
    }))
    const large = '💡'.repeat(40_000)
    messages.splice(0, messages.length, human(large))
    await service.consult({ question: 'Review' }, agent, new AbortController().signal)
    const fragments = fake.stream.mock.calls.map(([request]) => {
      const block = request.messages[0]!.content[0]!
      if (block.type !== 'text') throw new Error('Expected quoted text')
      expect(block.text.isWellFormed()).toBe(true)
      expect(block.text.length).toBeLessThan(32_000 - request.maxTokens!)
      return block.text
    })
    expect(fragments.length).toBeGreaterThan(1)
    expect(fragments.join('')).toContain(large)
    expect(JSON.stringify(host.starts[0]!['prompt']).match(/Verified summary/g)).toHaveLength(fragments.length)
  })

  it('reserves advisor history, output, and explicit evidence before adding the increment', async () => {
    const { service, host, fake, agent, messages } = await makeService('capacity')
    const signal = new AbortController().signal
    await service.consult({ question: 'First' }, agent, signal)
    const get = host.ctx.get
    const measure = vi.fn(() => ({ totalTokens: 185_000 }))
    Object.assign(host.ctx, { sessions: { get: () => ({}) }, get: (name: string) => name === 'tokenMeter' ? { measure } : get(name) })
    messages.push(human('字'.repeat(8000)))
    await service.consult({ question: 'Small update' }, agent, signal)
    expect(measure).toHaveBeenCalledOnce()
    expect(fake.stream).toHaveBeenCalledOnce()
    expect(JSON.stringify(host.sent[0]!.content)).toContain('Verified summary.')
    const result = await service.consult({ question: 'Review', evidence: '字'.repeat(10_000) }, agent, signal)
    expect(result.status).toBe('unavailable')
    expect(host.sent).toHaveLength(1)
    expect(fake.stream).toHaveBeenCalledOnce()
  })

  it('does not send partial summaries, leak errors or advance rejected deliveries', async () => {
    const { service, host, fake, agent, messages } = await makeService('retry-summary')
    const signal = new AbortController().signal
    await service.consult({ question: 'Start' }, agent, signal)
    messages.push(human('字'.repeat(71_000)))
    const failReplay = async function* (): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
    fake.stream.mockImplementationOnce(failReplay).mockImplementationOnce(failReplay)
      .mockImplementationOnce(failReplay)
      .mockImplementationOnce(async function* () {
        yield { type: 'text-delta', index: 0, text: 'incomplete' }
        yield { type: 'finish', reason: { kind: 'max-tokens' } }
      })
      .mockImplementationOnce(failReplay)
      .mockImplementationOnce(() => { throw new Error('sensitive provider details') })
    for (let i = 0; i < 3; i++) {
      const result = await service.consult({ question: 'Retry' }, agent, signal)
      expect(result.status).toBe('unavailable')
      expect(result.detail).not.toContain('sensitive provider details')
    }
    expect(host.sent).toHaveLength(0)
    const send = host.runtime.sendMessage
    host.runtime.sendMessage = async () => { throw new Error('Rejected') }
    await service.consult({ question: 'Rejected' }, agent, signal)
    host.runtime.sendMessage = send
    await service.consult({ question: 'Retry' }, agent, signal)
    expect(host.sent).toHaveLength(1)
    expect(fake.stream).toHaveBeenCalledTimes(8)
    for (const [request] of fake.stream.mock.calls) {
      if (request.system === undefined) expect(request.messages.slice(0, -1)).toEqual(messages)
      else expect(JSON.stringify(request.messages)).toContain('字'.repeat(71_000))
    }
  })

  it('cancels the summary together with the consultation and retries from the same material', async () => {
    const { service, host, fake, agent, messages } = await makeService('abort-summary')
    const controller = new AbortController()
    messages.push(human('字'.repeat(71_000)))
    fake.stream.mockImplementationOnce(async function* () {
      controller.abort()
      yield { type: 'finish', reason: { kind: 'stop' } }
    })
    const result = await service.consult({ question: 'Cancel' }, agent, controller.signal)
    expect(result.status).toBe('cancelled')
    expect(fake.stream.mock.calls[0]![0].signal?.aborted).toBe(true)
    expect(host.starts).toHaveLength(0)
    await service.consult({ question: 'Retry' }, agent, new AbortController().signal)
    expect(host.starts).toHaveLength(1)
    expect(fake.stream).toHaveBeenCalledTimes(2)
  })

  it('uses only the cold advisor surface and retries a failed history read without exposing its error', async () => {
    const { service, host, fake, agent, messages } = await makeService('cold')
    const signal = new AbortController().signal
    await service.consult({ question: 'First' }, agent, signal)
    const readSurface = vi.fn(async () => ({ events: [{ type: 'user/message', data: human('字'.repeat(181_000)) }] }))
      .mockRejectedValueOnce(new Error('PRIVATE DIAGNOSTIC'))
    Object.assign(host.ctx, { sessionQuery: { readSurface } })
    messages.push(human('字'.repeat(10_000)))
    const result = await service.consult({ question: 'First follow-up' }, agent, signal)
    expect(result.status).toBe('unavailable')
    expect(result.detail).not.toContain('PRIVATE DIAGNOSTIC')
    expect(host.sent).toHaveLength(0)
    await service.consult({ question: 'Retry' }, agent, signal)
    expect(fake.stream).toHaveBeenCalledOnce()
    expect(JSON.stringify(host.sent[0]!.content)).toContain('Verified summary.')
  })

  it('serializes concurrent consultations for one parent session under a single advisor', async () => {
    const { service, host, agent } = await makeService('concurrent')
    const [first, second] = await Promise.all([
      service.consult({ question: 'First concurrent review' }, agent, new AbortController().signal),
      service.consult({ question: 'Second concurrent review' }, agent, new AbortController().signal),
    ])
    expect(first.status).toBe('ok')
    expect(second.status).toBe('ok')
    expect(host.starts).toHaveLength(1)
    expect(host.sent).toHaveLength(1)
  })

  it('does not advance the context checkpoint when the advisor delivery is rejected', async () => {
    const { service, host, agent, messages } = await makeService('rejected-delivery')
    await service.consult({ question: 'First review' }, agent, new AbortController().signal)
    messages.push(createAssistantMessage({ content: [{ type: 'text', text: 'RETRY-EVIDENCE' }], source: { provider: 'demo', model: 'main' } }))
    const original = host.runtime.sendMessage
    host.runtime.sendMessage = async () => { throw new Error('not accepted') }
    const failed = await service.consult({ question: 'Failed review' }, agent, new AbortController().signal)
    expect(failed.status).toBe('unavailable')
    host.runtime.sendMessage = original
    await service.consult({ question: 'Retry review' }, agent, new AbortController().signal)
    expect((host.sent[0]!.content as Array<{ text: string }>)[0]!.text).toContain('RETRY-EVIDENCE')
  })

  it('persists only opaque message and tool-call ids for reload-safe incremental delivery', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-advisor-injection-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const first = new AdvisorInjectionStore(file)
    await first.record('session-a', { childId: 'advisor-child', messageIds: ['message-1'], toolCallIds: ['call-1'] })
    const reloaded = new AdvisorInjectionStore(file)
    expect(await reloaded.state('session-a')).toEqual({ childId: 'advisor-child', messageIds: ['message-1'], toolCallIds: ['call-1'] })
    const raw = await fs.readFile(file, 'utf8')
    expect(raw).not.toContain('Implement the feature')
    expect(raw).not.toContain('file body')
    const ids = Array.from({ length: 10_001 }, (_, i) => String(i))
    await reloaded.record('session-b', { childId: 'child-b', messageIds: ids, toolCallIds: ids })
    expect((await new AdvisorInjectionStore(file).state('session-b'))?.messageIds).toEqual(ids)
  })

  it('drops only the advisor settlement notice from later transcript projections', async () => {
    const { service, host, agent, messages } = await makeService('settlement-filter')
    await service.consult({ question: 'First review' }, agent, new AbortController().signal)
    const childId = String(host.starts[0]!['childId'])
    const notice = (senderSessionId: string) => createUserMessage({
      content: [{ type: 'text', text: senderSessionId === 'other-child' ? 'OTHER-SUBAGENT-SETTLED' : 'ADVISOR-SETTLED-NOTICE' }],
      source: { kind: 'subagent-settled', form: 'notice', summary: 'settled', senderSessionId },
    } as never)
    const otherNotice = notice('other-child')
    const advisorNotice = notice(childId)
    messages.push(otherNotice)
    messages.push(advisorNotice)
    expect(advisorSettlementChildIdOf(advisorNotice)).toBe(childId)
    expect(advisorSettlementChildIdOf(createUserMessage({ content: [{ type: 'text', text: 'not a notice' }], source: { kind: 'user' } }))).toBeUndefined()
    expect(withoutAdvisorSettlementMessages([otherNotice, advisorNotice], childId)).toEqual([otherNotice])

    await service.consult({ question: 'Second review' }, agent, new AbortController().signal)
    const text = (host.sent[0]!.content as Array<{ text: string }>)[0]!.text
    expect(text).not.toContain('ADVISOR-SETTLED-NOTICE')
    expect(text).toContain('OTHER-SUBAGENT-SETTLED')
  })
})

describe('async advisor activation', () => {
  it('returns an activation id before the advisor settles and records the settlement later', async () => {
    const { service, host, store, agent } = await makeService('async-start')
    let resolveResult!: (value: { output: Array<{ type: 'text'; text: string }>; stopReason: string }) => void
    host.runtime.startActivation = async (spec) => {
      host.starts.push(spec)
      const childId = String(spec['childId'])
      host.children.push({ kind: 'child', id: childId, parentId: 'session-a', depth: 1, name: 'advisor', label: '顾问', mode: 'continuable', activity: 'active' })
      return { childId, name: 'advisor', result: new Promise(resolve => { resolveResult = resolve }) }
    }
    const started = await service.startConsultation({ question: 'Check completeness' }, agent, new AbortController().signal)
    expect(started).toMatchObject({ status: 'started', advice: '' })
    expect(started.activationId).toBe(String(host.starts[0]!['childId']))
    expect(host.starts[0]).toMatchObject({ delivery: 'parent' })
    expect((await store.state('session-a')).activeConsultation?.question).toBe('Check completeness')
    expect((await store.state('session-a')).consultations).toEqual([])

    resolveResult({ output: [{ type: 'text', text: 'The settlement advice.' }], stopReason: 'completed' })
    await vi.waitFor(async () => {
      const state = await store.state('session-a')
      expect(state.activeConsultation).toBeNull()
      expect(state.consultations[0]).toMatchObject({ status: 'ok', advice: 'The settlement advice.' })
    })
  })

  it('reuses the existing advisor through parent-delivered settlement without waiting', async () => {
    const { service, host, agent } = await makeService('async-reuse')
    host.children.push({ kind: 'child', id: 'existing-advisor', parentId: 'session-a', depth: 1, name: 'advisor', label: '顾问', mode: 'continuable', activity: 'inactive' })
    const started = await service.startConsultation({ question: 'Second review' }, agent, new AbortController().signal)
    expect(started).toMatchObject({ status: 'started', activationId: 'existing-advisor' })
    expect(host.starts).toHaveLength(0)
    expect(host.sent).toHaveLength(1)
    await vi.waitFor(async () => {
      expect((await service.selections.state('session-a')).consultations[0]).toMatchObject({ status: 'ok', advice: 'Consider the empty-input case.' })
    })
  })
})
