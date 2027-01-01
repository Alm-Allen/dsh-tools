import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'
import { ADVISOR_STATE_PATH, CONSULT_ADVISOR_TOOL_NAME } from '../src/shared/advisor-contracts.ts'
import { OPTIMIZER_PATH } from '../src/shared/prompt-optimizer.ts'
import { REASONING_SEED_MODELS_PATH } from '../src/shared/seed-contracts.ts'
import { USAGE_STATS_PATH } from '../src/shared/usage-stats.ts'
import { MEMORY_MANAGEMENT_PATH } from '../src/shared/memory-contracts.ts'
import { MEMORY_TRANSFER_PATH } from '../src/shared/memory-transfer.ts'
import { MEMORY_MAINTENANCE_PATH } from '../src/shared/memory-maintenance.ts'
import { registerMemoryManagementRoute } from '../src/host/memory/management.ts'
import { ROUTE_PREFIX } from '../src/compat.ts'

describe('dsh-tools host entry', () => {
  it('registers the seed listener, its route, and the advisor tool and state route', () => {
    const listeners: Array<{ event: string; listener: unknown; options?: unknown }> = []
    const routes: Array<{ path: string; handler: unknown }> = []
    const tools: Array<{ name: string }> = []
    const included: Array<{ getAll(scope?: unknown): readonly { name: string }[] }> = []
    const guards: Array<(execution: { name: string; agent?: unknown }) => unknown> = []
    const injected: string[][] = []
    const context = {
      [Context.components]: new Map(),
      effect: (run: () => unknown) => { run(); return () => undefined },
      on: (event: string, listener: unknown, options?: unknown) => { listeners.push({ event, listener, options }); return () => undefined },
      inject: (names: string[]) => { injected.push(names); return () => undefined },
      get: () => undefined,
      tools: {
        register: (tool: { name: string }) => { tools.push(tool); return () => undefined },
        include: (source: { getAll(scope?: unknown): readonly { name: string }[] }) => { included.push(source); return () => undefined },
        guard: (guard: (execution: { name: string; agent?: unknown }) => unknown) => { guards.push(guard); return () => undefined },
      },
      webServer: { register: (route: { path: string; handler: unknown }) => { routes.push(route); return () => undefined } },
      systemPrompt: { section: () => () => undefined, context: () => () => undefined },
      llm: {},
    }
    apply(context as never, {})
    expect(listeners.some((entry) => entry.event === 'llm/stream')).toBe(true)
    expect(listeners.some((entry) => entry.event === 'agent/pre-step')).toBe(true)
    expect(listeners.some((entry) => entry.event === 'session/event')).toBe(true)
    expect(listeners.some(entry => entry.event === 'workspace/session-deleted')).toBe(true)
    expect(routes.map((route) => route.path)).toEqual([
      USAGE_STATS_PATH,
      `${ROUTE_PREFIX}/reasoning-seed`,
      REASONING_SEED_MODELS_PATH,
      ADVISOR_STATE_PATH,
      `${ROUTE_PREFIX}/advisor/settings`,
      MEMORY_MANAGEMENT_PATH,
      MEMORY_TRANSFER_PATH,
      MEMORY_MAINTENANCE_PATH,
      OPTIMIZER_PATH,
    ])
    expect(tools.map((tool) => tool.name)).toContain(CONSULT_ADVISOR_TOOL_NAME)
    const standard = { session: { header: { agentPreset: 'standard' } } }
    const exposedTools = included.flatMap(source => source.getAll(standard)).map(tool => tool.name)
    expect(exposedTools).toEqual(expect.arrayContaining(['memory_write', 'memory_read', 'memory_update', 'memory_delete', 'memory_list', 'memory_search', 'memory_vector_search', 'work_history_write', 'memory_register_projects']))
    expect(exposedTools).not.toContain('memory_research')
    expect(included.flatMap(source => source.getAll({ session: { header: { agentPreset: 'chat' } } }))).toEqual([])
    expect(guards.some(guard => guard({ name: 'memory_write', agent: { session: { header: { agentPreset: 'chat' } } } }) !== undefined)).toBe(true)
    expect(injected).toContainEqual(['subprocess', 'sandboxPolicy', 'shellEnv', 'workingDirectory'])
  })

  it('registers the memory transfer route with the management route and unregisters both together', () => {
    const registered: string[] = []
    const removed: string[] = []
    const context = {
      webServer: {
        register: (route: { path: string }) => {
          registered.push(route.path)
          return () => { removed.push(route.path) }
        },
      },
    }
    const stop = registerMemoryManagementRoute(context as never, {} as never)
    expect(registered).toEqual([MEMORY_MANAGEMENT_PATH, MEMORY_TRANSFER_PATH])
    stop()
    expect(removed).toEqual([MEMORY_MANAGEMENT_PATH, MEMORY_TRANSFER_PATH])
  })

  it('keeps old optimizer routes and reads an optional effort with the provider and model atomically', () => {
    expect(Config({}).promptOptimizer?.get()).toEqual({ provider: '', model: '' })
    const promptOptimizer = { provider: 'demo', model: 'writer' }
    expect(Config({ promptOptimizer }).promptOptimizer?.get()).toEqual(promptOptimizer)
    const withEffort = { ...promptOptimizer, reasoningEffort: 'xhigh' }
    expect(Config({ promptOptimizer: withEffort }).promptOptimizer?.get()).toEqual(withEffort)
  })

  it('keeps periodic memory reminders, startup research and maintenance enabled with a unified memory model', () => {
    expect(Config({}).memoryRuntimeContextEnabled?.get()).toBe(true)
    expect(Config({}).memoryResearchOnStart?.get()).toBe(true)
    expect(Config({}).memoryModelRoute?.get()).toEqual({ provider: '', model: '' })
    expect(Config({}).memoryResearchModelRoute?.get()).toEqual({ provider: '', model: '' })
    expect(Config({}).memoryMaintenanceEnabled?.get()).toBe(true)
    expect(Config({}).memoryMaintenanceModelRoute?.get()).toEqual({ provider: '', model: '' })
    expect(Config({ memoryMaintenanceEnabled: false, memoryMaintenanceModelRoute: { provider: 'care', model: 'keeper' } }).memoryMaintenanceEnabled?.get()).toBe(false)
    const memoryModelRoute = { provider: 'review', model: 'reader', reasoningEffort: 'low' }
    const config = Config({ memoryRuntimeContextEnabled: false, memoryResearchOnStart: true, memoryModelRoute })
    expect(config.memoryRuntimeContextEnabled?.get()).toBe(false)
    expect(config.memoryResearchOnStart?.get()).toBe(true)
    expect(config.memoryModelRoute?.get()).toEqual(memoryModelRoute)
    expect(config.promptOptimizer?.get()).toEqual({ provider: '', model: '' })
    expect(config.advisorModelRoute?.get()).toEqual({ provider: '', model: '' })
  })

  it('enables session alerts and window notifications by default', () => {
    const config = Config({})
    expect(config.windowNotifications?.get()).toBe('always')
    expect(config.turnNotifications?.get()).toBe(true)
    expect(config.interactionNotifications?.get()).toBe(true)
    expect(Object.keys(config)).not.toContain('pressureNotifications')
    expect(Config({ windowNotifications: 'off' }).windowNotifications?.get()).toBe('off')
  })

  it('disables automatic compaction by default and accepts an explicit opt-in', () => {
    expect(Config({}).autoCompaction?.get()).toBe(false)
    expect(Config({ autoCompaction: true }).autoCompaction?.get()).toBe(true)
  })

  it('no longer declares a visibility override and accepts older settings', () => {
    expect(Config({})).not.toHaveProperty('hidePluginReadme')
    expect(() => Config({ hidePluginReadme: true })).not.toThrow()
  })

  it('ships with condensed reasoning and the advisor default switches off', () => {
    expect(Config({}).reasoningSeed?.get()).toBe(false)
    expect(Config({}).advisorDefaultEnabled?.get()).toBe(false)
  })

  it('ships Git Bash takeover enabled with automatic path detection', () => {
    expect(Config({}).gitBashShellTakeover?.get()).toBe(true)
    expect(Config({}).gitBashPath?.get()).toBe('')
    expect(Config({ gitBashShellTakeover: false, gitBashPath: 'C:\\Git\\bin\\bash.exe' }).gitBashShellTakeover?.get()).toBe(false)
    expect(Config({ gitBashPath: 'C:\\Git\\bin\\bash.exe' }).gitBashPath?.get()).toBe('C:\\Git\\bin\\bash.exe')
  })

  it('does not offer advisor token limit settings', () => {
    const keys = Object.keys(Config({}))
    expect(keys).not.toContain('advisorSessionTokenBudget')
    expect(keys).not.toContain('advisorMaxTokens')
    expect(keys).not.toContain('advisorContextTokenBudget')
  })

  it('does not gate loading with DSH version declarations', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      engines?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    expect(manifest.engines?.dsh).toBeUndefined()
    expect(Object.keys(manifest.peerDependencies ?? {}).filter((name) => name === '@deepseek-ai/dsh' || name.startsWith('@deepseek-ai/dsh-'))).toEqual([])
  })
})
