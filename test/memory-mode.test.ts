import { describe, expect, it } from 'vitest'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { installMemory } from '../src/host/memory/index.ts'
import { includeMemoryModeTools, isMemoryModeAgent, isMemoryModeSession, readAgentPreset } from '../src/host/memory/mode.ts'
import { MEMORY_TOOL_NAMES } from '../src/host/memory/tools.ts'
import { WORK_HISTORY_TOOL_NAME } from '../src/shared/memory-contracts.ts'
import { MEMORY_REGISTER_PROJECTS_TOOL_NAME } from '../src/shared/memory-registration.ts'

type ToolSource = {
  get(name: string, scope?: unknown): ToolDefinition | undefined
  getAll(scope?: unknown): readonly ToolDefinition[]
}

function agentWithPreset(agentPreset: string) {
  return { session: { header: { agentPreset } } }
}

describe('memory mode gate', () => {
  it('uses the latest recorded preset and allows only standard and PTC', () => {
    expect(isMemoryModeSession(undefined)).toBe(false)
    expect(isMemoryModeSession({ header: { agentPreset: 'standard' } })).toBe(true)
    expect(isMemoryModeSession({ header: { agentPreset: 'ptc' } })).toBe(true)
    for (const agentPreset of ['chat', 'minimal', 'cordis', 'custom', 'dsh-tools-advisor']) {
      expect(isMemoryModeSession({ header: { agentPreset } })).toBe(false)
    }
    expect(readAgentPreset({
      header: { agentPreset: 'standard' },
      snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'ptc' } }],
    })).toBe('ptc')
    expect(isMemoryModeSession({
      header: { agentPreset: 'ptc' },
      snapshotEvents: () => [{ type: 'agent-preset/selected', data: { agentPreset: 'chat' } }],
    })).toBe(false)
    const projectedCtx = {
      get: (name: string) => name === 'agentPresets' ? { presetForSession: () => 'ptc' } : undefined,
    } as never
    expect(isMemoryModeSession({ header: { agentPreset: 'chat' } }, projectedCtx)).toBe(true)
    const composedCtx = {
      get: (name: string) => name === 'agentPresets' ? { composedPreset: () => 'standard', presetForSession: () => 'cordis' } : undefined,
    } as never
    expect(readAgentPreset({ header: { agentPreset: 'cordis' } }, composedCtx)).toBe('standard')
    expect(isMemoryModeSession({ header: { agentPreset: 'cordis' } }, composedCtx)).toBe(true)
    const customCordisCtx = {
      get: (name: string) => name === 'agentPresets' ? { composedPreset: () => 'cordis', presetForSession: () => 'standard' } : undefined,
    } as never
    expect(isMemoryModeSession({ header: { agentPreset: 'standard' } }, customCordisCtx)).toBe(false)
    const unrecordedCtx = {
      get: (name: string) => name === 'agentPresets' ? { presetForSession: () => null } : undefined,
    } as never
    expect(isMemoryModeSession({ header: { agentPreset: 'standard' } }, unrecordedCtx)).toBe(true)
    expect(isMemoryModeAgent(agentWithPreset('ptc'))).toBe(true)
    expect(isMemoryModeAgent(null)).toBe(false)
  })

  it('includes tools only for agent scopes in standard and PTC modes', () => {
    const tool = defineTool({
      name: MEMORY_TOOL_NAMES.write,
      description: 'Save one memory.',
      parameters: {},
      output: { schema: { type: 'json' }, render: () => [] },
      execute: async () => ({}),
    })
    let source: ToolSource | undefined
    const ctx = {
      tools: {
        include: (value: ToolSource) => { source = value; return () => {} },
      },
    } as never
    const stop = includeMemoryModeTools(ctx, [tool])
    expect(source!.get('memory_write', agentWithPreset('standard'))).toBe(tool)
    expect(source!.get('memory_write', agentWithPreset('ptc'))).toBe(tool)
    expect(source!.get('memory_write', agentWithPreset('chat'))).toBeUndefined()
    expect(source!.getAll(agentWithPreset('ptc'))).toEqual([tool])
    for (const agentPreset of ['chat', 'minimal', 'cordis', 'custom']) {
      expect(source!.getAll(agentWithPreset(agentPreset))).toEqual([])
    }
    expect(source!.getAll()).toEqual([])
    stop()
  })

  it('guards every memory tool against other presets and hides them from those tool lists', () => {
    type CapturedSource = { getAll(scope?: unknown): readonly { name: string }[] }
    const sources: CapturedSource[] = []
    const guards: Array<(execution: { name: string; agent?: unknown }) => unknown> = []
    const ctx = {
      get: () => undefined,
      on: () => () => {},
      systemPrompt: { section: () => () => {} },
      tools: {
        include: (source: CapturedSource) => { sources.push(source); return () => {} },
        guard: (guard: (execution: { name: string; agent?: unknown }) => unknown) => { guards.push(guard); return () => {} },
      },
      webServer: { register: () => () => {} },
      llm: {},
    } as never
    const stop = installMemory(ctx, { memoryMaintenanceEnabled: { get: () => false } })
    const standardAgent = agentWithPreset('standard')
    const ptcAgent = agentWithPreset('ptc')
    const chatAgent = agentWithPreset('chat')
    const denial = (name: string, agent: unknown) => guards.map(guard => guard({ name, agent })).find(value => value !== undefined)
    const allNames = [
      ...Object.values(MEMORY_TOOL_NAMES),
      WORK_HISTORY_TOOL_NAME,
      MEMORY_REGISTER_PROJECTS_TOOL_NAME,
    ]
    for (const name of allNames) {
      expect(denial(name, standardAgent)).toBeUndefined()
      expect(denial(name, ptcAgent)).toBeUndefined()
      expect(denial(name, chatAgent)).toContain('传统模式和 PTC 模式')
    }
    expect(denial('read', chatAgent)).toBeUndefined()
    expect(sources.flatMap(source => source.getAll(chatAgent))).toEqual([])
    expect(sources.flatMap(source => source.getAll(standardAgent)).map(tool => tool.name)).toEqual(expect.arrayContaining(allNames))
    stop()
  })
})
