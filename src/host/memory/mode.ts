import type { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'

interface PresetSession {
  readonly header?: { readonly agentPreset?: unknown }
  readonly snapshotEvents?: () => readonly unknown[]
}

interface PresetSelectionEvent {
  readonly type?: unknown
  readonly data?: { readonly agentPreset?: unknown }
}

interface AgentPresetsView {
  composedPreset?(ctx: Context): string | undefined
  presetForSession?(session: unknown): string | null | undefined
}

function readProjectedPreset(ctx: Context | undefined, session: unknown): string | undefined {
  if (ctx === undefined || typeof session !== 'object' || session === null) return undefined
  try {
    const presets = ctx.get('agentPresets') as AgentPresetsView | undefined
    const composed = presets?.composedPreset?.(ctx)
    if (typeof composed === 'string') return composed
    const preset = presets?.presetForSession?.(session)
    return typeof preset === 'string' ? preset : undefined
  } catch {
    return undefined
  }
}

export function readAgentPreset(session: unknown, ctx?: Context): string | undefined {
  const projected = readProjectedPreset(ctx, session)
  if (projected !== undefined) return projected
  if (typeof session !== 'object' || session === null) return undefined
  const candidate = session as PresetSession
  const events = candidate.snapshotEvents?.()
  if (Array.isArray(events)) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index] as PresetSelectionEvent | undefined
      if (event?.type === 'agent-preset/selected' && typeof event.data?.agentPreset === 'string') return event.data.agentPreset
    }
  }
  const preset = candidate.header?.agentPreset
  return typeof preset === 'string' ? preset : undefined
}

export function isMemoryModeSession(session: unknown, ctx?: Context): boolean {
  const preset = readAgentPreset(session, ctx)
  return preset === 'standard' || preset === 'ptc'
}

export function isMemoryModeAgent(agent: unknown): boolean {
  if (typeof agent !== 'object' || agent === null) return false
  const candidate = agent as { readonly session?: unknown; readonly ctx?: Context }
  return isMemoryModeSession(candidate.session, candidate.ctx)
}

export function includeMemoryModeTools(ctx: Context, definitions: readonly ToolDefinition[]): () => void {
  const definitionsByName = new Map(definitions.map(tool => [tool.name, tool]))
  return ctx.tools.include({
    get: (name, scope) => isMemoryModeAgent(scope) ? definitionsByName.get(name) : undefined,
    getAll: scope => isMemoryModeAgent(scope) ? definitions : [],
  })
}
