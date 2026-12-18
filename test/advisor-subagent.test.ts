import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantMessage, createToolResultMessage, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AdvisorService } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'
import { AdvisorSubagentExecutor, advisorSubagentAllowedToolNames, advisorSubagentPresetDefinition, filterAdvisorSubagentTools, type AdvisorSubagentRuntime } from '../src/host/advisor/subagent.ts'
import { advisorSettlementChildIdOf, advisorSubagentToolRestriction, installAdvisorAssemblyToolFilter, withoutAdvisorSettlementMessages } from '../src/host/advisor/index.ts'
import { AdvisorInjectionStore } from '../src/host/advisor/context-injection-store.ts'
import { projectAdvisorTranscript } from '../src/host/advisor/transcript.ts'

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
  const stream = vi.fn((_options: GenerateOptions<'advisor'>) => (async function* (): AsyncIterable<StreamChunk> {})())
  return { llm: { stream, resolveModelInfo: async () => ({ contextWindow: 200000, maxTokens: 8192, inputModalities: ['text'] }) }, stream }
}

async function makeService(suffix: string) {
  const file = path.join(os.tmpdir(), `dsh-tools-advisor-subagent-${process.pid}-${Date.now()}-${suffix}.json`)
  files.push(file)
  const store = new AdvisorSelectionStore(defaults, file)
  await store.update('session-a', { enabled: true, selection: { provider: 'demo', model: 'reviewer', reasoningEffort: 'high' } })
  const host = subagentHost()
  const fake = fakeLlm()
  const service = new AdvisorService(store, fake.llm, () => 'en', new AdvisorSubagentExecutor(host.ctx as never))
  const messages = [
    createUserMessage({ content: [{ type: 'text', text: 'Implement the feature' }], source: { kind: 'user' } }),
    createAssistantMessage({ content: [{ type: 'text', text: 'I will inspect the files.' }, { type: 'tool-call', id: 'call-1' as never, name: 'read', arguments: '{}' }], source: { provider: 'demo', model: 'main' } }),
    createToolResultMessage({ callId: 'call-1' as never, content: [{ type: 'text', text: 'file body' }], isError: false }),
  ]
  const agent = { id: 'session-a', session: { id: 'session-a', deriveMessages: () => messages } }
  return { service, store, host, fake, agent, messages }
}

describe('advisor subagent preset', () => {
  it('keeps the preset private and builds the approved tool set in code', async () => {
    const definition = advisorSubagentPresetDefinition() as {
      id: string
      plugins: Array<{ id: string; name: string; group?: boolean; isolate?: Record<string, boolean>; config?: unknown }>
    }
    expect(definition.id).toBe('dsh-tools-advisor')
    const byId = new Map(definition.plugins.map((plugin) => [plugin.id, plugin]))
    expect(byId.get('tool-fs-search')?.config).toMatchObject({ sampleOverCapGlobResults: false })
    expect(byId.get('tool-fs')?.config).toMatchObject({ applyPatch: true, write: false, edit: false })
    expect(String((byId.get('persona')?.config as Record<string, unknown> | undefined)?.['prefix'])).toContain('You are a read-only advisor subagent')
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
    expect(compactionPlugins[0]?.config).toEqual({ thresholdRatio: 0.9, headroomTokens: 0, maxTokens: 65536, auto: true })
    expect(compactionPlugins[1]?.config).toBeUndefined()
    expect(compactionPlugins[2]?.config).toEqual({ thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
    expect(advisorSubagentAllowedToolNames('win32')).toEqual(['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'apply_patch', 'pwsh'])
    expect(advisorSubagentAllowedToolNames('linux')).toContain('bash')
    expect(advisorSubagentAllowedToolNames('win32')).not.toContain('consult_advisor')
    expect(filterAdvisorSubagentTools([{ name: 'read' }, { name: 'cua_run_code' }, { name: 'consult_advisor' }]).map((tool) => tool.name)).toEqual(['read'])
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
    const service = { assemble: async (_context?: { agent?: unknown }) => ({ tools: [{ name: 'read' }, { name: 'cua_run_code' }, { name: 'timeline_tasks' }], sections: [], contexts: [], variables: {} }) }
    const dispose = installAdvisorAssemblyToolFilter({ systemPrompt: service } as never, () => true)
    const assembly = await service.assemble({ agent: {} })
    expect(assembly.tools.map((tool) => tool.name)).toEqual(['read'])
    dispose()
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
    expect(host.presetActive()).toBe(false)
  })

  it('reuses the one advisor child with sendMessage and selects its updated model', async () => {
    const { service, store, host, agent } = await makeService('reuse')
    const reader = new AbortController()
    await service.consult({ question: 'First review' }, agent, reader.signal)
    await store.update('session-a', { selection: { provider: 'demo', model: 'reviewer-2' } })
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

  it('keeps long evidence, tool output and middle turns intact, including after the child is replaced', async () => {
    const { service, host, agent, messages } = await makeService('full-text')
    const longText = '完整正文'.repeat(60_000)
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
