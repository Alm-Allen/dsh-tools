import { describe, expect, it, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'
import { ADVISOR_STATE_PATH, CONSULT_ADVISOR_TOOL_NAME } from '../src/shared/advisor-contracts.ts'
import { REASONING_SEED_MODELS_PATH } from '../src/shared/seed-contracts.ts'
import { ROUTE_PREFIX } from '../src/compat.ts'

describe('dsh-tools host entry', () => {
  it('registers the seed listener, its route, and the advisor tool and state route', () => {
    const listeners: Array<{ event: string; listener: unknown; options?: unknown }> = []
    const routes: Array<{ path: string; handler: unknown }> = []
    const tools: Array<{ name: string }> = []
    const context = {
      effect: (run: () => unknown) => { run(); return () => undefined },
      on: (event: string, listener: unknown, options?: unknown) => { listeners.push({ event, listener, options }); return () => undefined },
      get: () => undefined,
      tools: { register: (tool: { name: string }) => { tools.push(tool); return () => undefined } },
      webServer: { register: (route: { path: string; handler: unknown }) => { routes.push(route); return () => undefined } },
      llm: {},
    }
    apply(context as never, {})
    expect(listeners.some((entry) => entry.event === 'llm/stream')).toBe(true)
    expect(routes.map((route) => route.path)).toEqual([
      `${ROUTE_PREFIX}/reasoning-seed`,
      REASONING_SEED_MODELS_PATH,
      ADVISOR_STATE_PATH,
    ])
    expect(tools.map((tool) => tool.name)).toContain(CONSULT_ADVISOR_TOOL_NAME)
  })

  it('ships with the plugin page document hidden by default', () => {
    expect(Config({}).hidePluginReadme?.get()).toBe(true)
  })
})
