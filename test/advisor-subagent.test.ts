import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantMessage, createToolResultMessage, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { AdvisorService } from '../src/host/advisor/index.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from '../src/host/advisor/selection-store.ts'
import { AdvisorSubagentExecutor, advisorSubagentAllowedToolNames, advisorSubagentPresetDefinition, filterAdvisorSubagentTools, type AdvisorSubagentRuntime } from '../src/host/advisor/subagent.ts'
import { advisorSubagentToolRestriction, installAdvisorAssemblyToolFilter } from '../src/host/advisor/index.ts'
import { projectAdvisorTranscript } from '../src/host/advisor/transcript.ts'
import { ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET } from '../src/shared/advisor-contracts.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map((file) => fs.unlink(file).catch(() => undefined))) })

function defaults(): AdvisorDefaults {
  return { selection: null, maxTokens: 4096, timeoutMs: 540000, maxRetries: 1, contextTokenBudget: 100000, sessionTokenBudget: ADVISOR_DEFAULT_SESSION_TOKEN_BUDGET }
}

function subagentHost() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const children: Array<Record<string, unknown>> = []
  const starts: Array<Record<string, unknown>> = []
  const sent: Array<{ targetId: string; content: unknown; }> = []
  const selected: unknown[] = []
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
    selectModel: async (...args) => { selected.push(args); return undefined },
  }
  const ctx = {
    get: (name: string) => name === 'subagents' ? runtime : name === 'agentPresets' ? presetRegistry : undefined,
    on: (name: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(name) ?? new Set()
      set.add(listener); listeners.set(name, set)
      return () => set.delete(listener)
    },
  }
  return { ctx, starts, sent, selected, children, presetRegistrations, presetActive: () => presetActive }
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
  return { service, store, host, fake, agent }
}

describe('advisor subagent preset', () => {
  it('keeps the preset private and builds the approved tool set in code', async () => {
    const definition = advisorSubagentPresetDefinition() as { id: string; plugins: Array<{ id: string; config?: Record<string, unknown> }> }
    expect(definition.id).toBe('dsh-tools-advisor')
    const byId = new Map(definition.plugins.map((plugin) => [plugin.id, plugin]))
    expect(byId.get('tool-fs-search')?.config).toMatchObject({ sampleOverCapGlobResults: false })
    expect(byId.get('tool-fs')?.config).toMatchObject({ applyPatch: true, write: false, edit: false })
    expect(String(byId.get('persona')?.config?.['prefix'])).toContain('You are a read-only advisor subagent')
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
    const transcript = projectAdvisorTranscript(messages, { contextTokenBudget: 100000, maxTokens: 4096, includeImages: true })
    const serialized = JSON.stringify(transcript)
    expect(serialized).not.toContain('PTC secrets')
    expect(serialized).not.toContain('PRIVATE REASONING')
    expect(serialized).toContain('Visible answer')
    expect(serialized).toContain('file body')
    expect(transcript.messages.some((message) => message.content.some((block) => block.type === 'reasoning'))).toBe(false)
    expect(Object.hasOwn(transcript, 'sourceSystem')).toBe(false)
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
    expect((host.selected[0] as unknown[])[1]).toMatchObject({ provider: 'demo', model: 'reviewer-2' })
    expect(host.presetRegistrations).toHaveLength(2)
    expect(host.presetActive()).toBe(false)
  })
})
