import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AdvisorFocus, AdvisorResult, AdvisorRoute, AdvisorUsage } from '../../shared/advisor-contracts.ts'
import type { ProgressUpdateLanguage } from './language.ts'
import { ADVISOR_OUTPUT_CONTRACT, ADVISOR_SYSTEM_PROMPT, advisorFocusDirective, advisorLanguageDirective } from './prompt.ts'
import type { AdvisorTranscriptProjection } from './transcript.ts'
import type { AdvisorInjectionCheckpoint, AdvisorInjectionStore } from './context-injection-store.ts'

export const ADVISOR_SUBAGENT_NAME = 'advisor'
export const ADVISOR_SUBAGENT_LABEL = '顾问'
export const ADVISOR_SUBAGENT_PRESET = 'dsh-tools-advisor'

/** The tools the advisor preset actually loads; globally registered tools are not included. */
export function advisorSubagentAllowedToolNames(platform: string = process.platform): readonly string[] {
  return ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'apply_patch', platform === 'win32' ? 'pwsh' : 'bash']
}

/** Keep only the allowlist; globally included tools (for example cua_run_code) are own-scope leaks. */
export function filterAdvisorSubagentTools<T extends { readonly name?: unknown }>(tools: readonly T[]): T[] {
  const allowed = new Set<string>(advisorSubagentAllowedToolNames())
  return tools.filter((tool) => typeof tool.name === 'string' && allowed.has(tool.name))
}

/**
 * The advisor preset is an implementation detail, not a user-selectable preset:
 * it is registered only for the instant a child is mounted or resumed, then removed
 * from the preset registry. Its plugin list is therefore built from the same
 * prompt constant as the subagent's system prompt, not duplicated in cordis.patch.yml.
 */
export function advisorSubagentPresetDefinition() {
  return {
    id: ADVISOR_SUBAGENT_PRESET,
    order: 50,
    plugins: [
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { complete: true, prefix: ADVISOR_SYSTEM_PROMPT } },
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: true, write: false, edit: false, applyPatch: true } },
      { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
      { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { search: true, fetch: true } },
      { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: process.platform === 'win32' },
      { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: process.platform !== 'win32' },
    ],
  }
}
type RecordLike = Record<string, unknown>

export interface AdvisorSubagentInput {
  question: string
  focusKind: AdvisorFocus
  language: ProgressUpdateLanguage
  transcript: AdvisorTranscriptProjection
  route: AdvisorRoute
  maxTokens: number
  timeoutMs: number
}

export interface AdvisorSubagentRuntime {
  listDescendants(rootSessionId: string, signal?: AbortSignal): Promise<readonly RecordLike[]>
  startActivation(spec: RecordLike): Promise<AdvisorSubagentActivation>
  sendMessage(sender: unknown, targetId: string, content: ContentBlock[], options: { signal: AbortSignal }): Promise<unknown>
  selectModel?(childId: string, selection: AdvisorRoute, authority: { kind: 'ancestor'; agent: unknown }, signal: AbortSignal): Promise<unknown>
}

export interface AdvisorSubagentActivation {
  childId: string
  name?: string
  result: Promise<AdvisorSubagentResult>
}

export interface AdvisorSubagentResult {
  output?: readonly ContentBlock[]
  stopReason?: string
  diagnostic?: string
}

function record(value: unknown): RecordLike {
  return typeof value === 'object' && value !== null ? value as RecordLike : {}
}

function textOfBlock(block: ContentBlock): string {
  if (block.type === 'text') return block.text
  if (block.type === 'tool-call') return `[tool call ${block.name}] ${block.arguments}`
  if (block.type === 'image') return '[image]'
  if (block.type === 'file') return '[file]'
  return ''
}

function speakerOf(message: unknown): string {
  const value = record(message)
  const role = String(value['role'] ?? 'unknown')
  if (role === 'assistant') return 'MAIN AGENT MESSAGE (written by the main agent, not by you)'
  if (role === 'tool') return 'TOOL RESULT returned to the main agent'
  if (role === 'user') {
    const source = record(value['source'])
    const kind = typeof source['kind'] === 'string' ? source['kind'] : 'unknown'
    return kind === 'user' ? 'HUMAN USER MESSAGE' : `INJECTED USER-ROLE CONTEXT (${kind}, not a human message)`
  }
  if (role === 'developer') return 'DEVELOPER CONTEXT FOR THE MAIN AGENT'
  return `${role.toUpperCase()} MESSAGE`
}

/**
 * Render the already-projected transcript as quoted data. It must never be sent
 * as native assistant/tool messages to the advisor: those roles would claim the
 * main agent's history is the advisor's own. The subagent message carrier adds
 * its own `Agent lead sent a message:` prefix around this text.
 */
export function renderAdvisorTranscriptDocument(transcript: AdvisorTranscriptProjection): string {
  const parts: string[] = transcript.incremental
    ? ['<<<INCREMENTAL_UPDATE_OF_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>',
        'This is a follow-up consultation. Only main-agent conversation messages not supplied in an earlier consultation are quoted below; the transcript already supplied in your earlier consultation remains in your conversation history.']
    : ['<<<QUOTED_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>']
  if (transcript.messages.length === 0) parts.push('No new main-agent conversation messages were supplied for this consultation.')
  transcript.messages.forEach((message, index) => {
    const value = record(message)
    const content = (Array.isArray(value['content']) ? value['content'] as ContentBlock[] : []).filter((block) => block.type !== 'reasoning')
    parts.push(`[${index + 1}] ${speakerOf(message)}`, content.map(textOfBlock).join('\n'))
  })
  if (transcript.omittedMessages > 0) parts.push(`[${transcript.omittedMessages} middle messages were omitted to fit the advisor context window.]`)
  if (transcript.orphanedToolCalls > 0) parts.push(`[${transcript.orphanedToolCalls} tool results fell outside that window; their calls carry an explicit placeholder.]`)
  parts.push('<<<END_QUOTED_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>')
  return parts.join('\n\n')
}

export function renderAdvisorSubagentMessage(input: AdvisorSubagentInput): string {
  return [
    input.question,
    advisorFocusDirective(input.focusKind),
    advisorLanguageDirective(input.language),
    renderAdvisorTranscriptDocument(input.transcript),
    ADVISOR_OUTPUT_CONTRACT,
  ].join('\n\n')
}

function textOfOutput(output: unknown): string {
  if (!Array.isArray(output)) return ''
  const blocks = output as ContentBlock[]
  const text = blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  if (text !== '') return text
  return blocks.map(textOfBlock).join('\n').trim()
}

function usageOf(value: unknown): AdvisorUsage | undefined {
  const usage = record(value)
  if (Object.keys(usage).length === 0) return undefined
  const number = (key: string): number => typeof usage[key] === 'number' ? usage[key] as number : 0
  return {
    inputTokens: number('uncachedInputTokens'),
    outputTokens: number('outputTokens'),
    cacheReadTokens: number('cacheReadTokens'),
    cacheWriteTokens: number('cacheWriteTokens'),
    calls: 1,
  }
}

function subtractUsage(after: AdvisorUsage | undefined, before: AdvisorUsage | undefined): AdvisorUsage | undefined {
  if (after === undefined) return undefined
  const base = before ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 }
  return {
    inputTokens: Math.max(0, after.inputTokens - base.inputTokens),
    outputTokens: Math.max(0, after.outputTokens - base.outputTokens),
    cacheReadTokens: Math.max(0, after.cacheReadTokens - base.cacheReadTokens),
    cacheWriteTokens: Math.max(0, after.cacheWriteTokens - base.cacheWriteTokens),
    calls: 1,
  }
}

function unavailable(route: AdvisorRoute, detail: string): AdvisorResult {
  return { status: 'unavailable', advice: '', advisor: route, detail }
}

function timedSignal(signal: AbortSignal, timeoutMs: number): { signal: AbortSignal; timedOut: () => boolean; dispose: () => void } {
  const controller = new AbortController()
  let timedOut = false
  const relay = (): void => controller.abort(signal.reason)
  if (signal.aborted) relay()
  else signal.addEventListener('abort', relay, { once: true })
  const timer = setTimeout(() => { timedOut = true; controller.abort(new Error('Advisor consultation exceeded its deadline.')) }, timeoutMs)
  return {
    signal: controller.signal, timedOut: () => timedOut,
    dispose: () => { clearTimeout(timer); signal.removeEventListener('abort', relay) },
  }
}

function isAbort(error: unknown): boolean {
  return record(error)['name'] === 'AbortError' || record(error)['name'] === 'TimeoutError'
}

interface WaitingEnd { promise: Promise<RecordLike>; cancel: () => void }

export class AdvisorSubagentExecutor {
  private readonly injections = new Map<string, AdvisorInjectionCheckpoint>()

  constructor(private readonly ctx: Context, private readonly injectionStore?: AdvisorInjectionStore) {}

  /** The last successfully accepted per-parent-session transcript checkpoint, if any. */
  async injectedContext(sessionId: string): Promise<AdvisorInjectionCheckpoint | undefined> {
    if (this.injectionStore !== undefined) {
      try {
        const stored = await this.injectionStore.state(sessionId)
        if (stored !== undefined) {
          this.injections.set(sessionId, stored)
          return stored
        }
      } catch { /* Fall back to this process's accepted delivery memory. */ }
    }
    const found = this.injections.get(sessionId)
    return found === undefined ? undefined : { ...found, messageIds: [...found.messageIds], toolCallIds: [...found.toolCallIds] }
  }

  private async rememberInjection(sessionId: string, childId: string, transcript: AdvisorTranscriptProjection): Promise<void> {
    const previous = this.injections.get(sessionId)
    const sameChild = previous?.childId === childId
    const next: AdvisorInjectionCheckpoint = {
      childId,
      messageIds: [...new Set([...(sameChild ? previous.messageIds : []), ...(transcript.includedMessageIds ?? [])])],
      toolCallIds: [...new Set([...(sameChild ? previous.toolCallIds : []), ...(transcript.includedToolCallIds ?? [])])],
    }
    this.injections.set(sessionId, next)
    if (this.injectionStore !== undefined) await this.injectionStore.record(sessionId, next).catch(() => undefined)
  }

  runtime(): AdvisorSubagentRuntime | undefined {
    try {
      const get = (this.ctx as unknown as { get(name: string): unknown }).get
      const value = get.call(this.ctx, 'subagents') as AdvisorSubagentRuntime | undefined
      return value !== undefined && value !== null && typeof value.startActivation === 'function' ? value : undefined
    } catch { return undefined }
  }

  private agents(): { get?: (id: string) => unknown } | undefined {
    try { return (this.ctx as unknown as { get(name: string): unknown }).get('agents') as { get?: (id: string) => unknown } | undefined } catch { return undefined }
  }

  private usage(sessionId: string): AdvisorUsage | undefined {
    try {
      const sessions = (this.ctx as unknown as { get(name: string): unknown }).get('sessions') as { get?: (id: string) => unknown } | undefined
      const session = sessions?.get?.(sessionId)
      if (session === undefined) return undefined
      const projections = (this.ctx as unknown as { get(name: string): unknown }).get('sessionProjections') as { getProjections?: (session: unknown, keys: string[]) => { values?: RecordLike } } | undefined
      const snapshot = projections?.getProjections?.(session, ['tokenUsage'])
      return usageOf(snapshot?.values?.['tokenUsage'])
    } catch { return undefined }
  }

  private waitForEnd(childId: string, signal: AbortSignal): WaitingEnd {
    let cleanup = (): void => {}
    const promise = new Promise<RecordLike>((resolve, reject) => {
      const events = this.ctx as unknown as { on(name: string, listener: (...args: unknown[]) => void): () => void }
      const finish = (fn: () => void): void => { cleanup(); fn() }
      const onAbort = (): void => finish(() => reject(Object.assign(new Error('advisor consultation cancelled'), { name: 'AbortError' })))
      const off = events.on('subagent/end', (...args: unknown[]) => {
        const info = record(args[0])
        if (String(info['id'] ?? '') === childId) finish(() => resolve(info))
      })
      cleanup = () => { off(); signal.removeEventListener('abort', onAbort) }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    return { promise, cancel: () => cleanup() }
  }

  private resultOf(route: AdvisorRoute, output: unknown, stopReason: unknown, diagnostic: unknown, usage: AdvisorUsage | undefined): AdvisorResult {
    const advice = textOfOutput(output)
    const reason = typeof stopReason === 'string' ? stopReason : 'error'
    const detail = typeof diagnostic === 'string' && diagnostic !== '' ? diagnostic : undefined
    if (reason === 'completed') {
      if (advice === '') return { status: 'empty-output', advice: '', advisor: route, ...(usage === undefined ? {} : { usage }), detail: detail ?? '顾问子代理没有返回可见回答。' }
      return { status: 'ok', advice, advisor: route, ...(usage === undefined ? {} : { usage }) }
    }
    if (reason === 'max-tokens') return { status: 'truncated', advice, advisor: route, ...(usage === undefined ? {} : { usage }) }
    if (reason === 'refusal') return { status: 'declined', advice, advisor: route, ...(usage === undefined ? {} : { usage }), ...(detail === undefined ? {} : { detail }) }
    if (reason === 'aborted') return { status: 'cancelled', advice, advisor: route, ...(usage === undefined ? {} : { usage }), detail: detail ?? '顾问子代理已取消。' }
    return { status: 'unavailable', advice, advisor: route, ...(usage === undefined ? {} : { usage }), detail: detail ?? '顾问子代理运行失败。' }
  }

  private presetRegistry(): { register(definition: RecordLike): Promise<() => Promise<void>> } | undefined {
    try {
      const value = (this.ctx as unknown as { get(name: string): unknown }).get('agentPresets') as { register?: (definition: RecordLike) => Promise<() => Promise<void>> } | undefined
      return value !== undefined && value !== null && typeof value.register === 'function' ? value as { register(definition: RecordLike): Promise<() => Promise<void>> } : undefined
    } catch { return undefined }
  }

  private async withInternalPreset<T>(operation: () => Promise<T>): Promise<T> {
    const registry = this.presetRegistry()
    if (registry === undefined) throw new Error('当前 DSH 未提供 Agent 预设注册表，无法挂载顾问专用预设。')
    const unregister = await registry.register(advisorSubagentPresetDefinition() as unknown as RecordLike)
    try { return await operation() } finally { await unregister().catch(() => undefined) }
  }
  private async consultExisting(runtime: AdvisorSubagentRuntime, parent: unknown, parentSessionId: string, childId: string, text: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorResult> {
    const before = this.usage(childId)
    const waiting = this.waitForEnd(childId, signal)
    try {
      await this.withInternalPreset(async () => {
        if (runtime.selectModel !== undefined) {
          await runtime.selectModel(childId, input.route, { kind: 'ancestor', agent: parent }, signal)
        }
        await runtime.sendMessage(parent, childId, [{ type: 'text', text }], { signal })
      })
      await this.rememberInjection(parentSessionId, childId, input.transcript)
      const info = await waiting.promise
      const after = this.usage(childId)
      const usage = subtractUsage(after, before)
      return this.resultOf(input.route, info['lastAssistantMessage'], info['stopReason'], undefined, usage)
    } catch (error) {
      waiting.cancel()
      if (signal.aborted || isAbort(error)) return { status: 'cancelled', advice: '', advisor: input.route, detail: '顾问咨询已取消。' }
      return unavailable(input.route, error instanceof Error ? error.message : String(error))
    }
  }

  async consult(parent: unknown, parentSessionId: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorResult> {
    const runtime = this.runtime()
    if (runtime === undefined) return unavailable(input.route, '当前 DSH 未提供子代理服务，无法启动顾问子代理。')
    const gateway = timedSignal(signal, input.timeoutMs)
    try {
      let children: readonly RecordLike[]
      try { children = await runtime.listDescendants(parentSessionId, gateway.signal) }
      catch (error) { return unavailable(input.route, error instanceof Error ? error.message : String(error)) }
      const found = children.filter((entry) => entry['kind'] !== 'diagnostic' && entry['depth'] === 1 && entry['name'] === ADVISOR_SUBAGENT_NAME)
      if (found.length > 1) return unavailable(input.route, '发现多个名为 advisor 的子代理，无法保持顾问唯一。')
      const text = renderAdvisorSubagentMessage(input)
      if (found.length === 1) {
        const child = found[0]!
        if (child['mode'] !== 'continuable') return unavailable(input.route, '同名 advisor 子代理不是可继续的顾问子代理。')
        return await this.consultExisting(runtime, parent, parentSessionId, String(child['id']), text, input, gateway.signal)
      }
      const childId = randomUUID()
      let activation: AdvisorSubagentActivation
      try {
        activation = await this.withInternalPreset(() => runtime.startActivation({
          provider: 'spawn', parent, agentPreset: ADVISOR_SUBAGENT_PRESET, name: ADVISOR_SUBAGENT_NAME,
          label: ADVISOR_SUBAGENT_LABEL, prompt: [{ type: 'text', text }], delivery: 'caller',
          childId, signal: gateway.signal,
          agentOptions: { provider: input.route.provider, model: input.route.model, ...(input.route.reasoningEffort === undefined ? {} : { reasoningEffort: input.route.reasoningEffort }), maxTokens: input.maxTokens },
        }))
      } catch (error) { return unavailable(input.route, error instanceof Error ? error.message : String(error)) }
      await this.rememberInjection(parentSessionId, childId, input.transcript)
      const result = await activation.result
      const usage = this.usage(childId)
      return this.resultOf(input.route, result.output, result.stopReason, result.diagnostic, usage)
    } finally { gateway.dispose() }
  }
}
