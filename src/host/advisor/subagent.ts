import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, SessionId } from '@deepseek-ai/dsh-session'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { AdvisorFocus, AdvisorResult, AdvisorRoute, AdvisorUsage } from '../../shared/advisor-contracts.ts'
import type { ProgressUpdateLanguage } from './language.ts'
import { ADVISOR_OUTPUT_CONTRACT, ADVISOR_PTC_GUIDANCE, ADVISOR_SYSTEM_PROMPT, advisorFocusDirective, advisorLanguageDirective } from './prompt.ts'
import type { AdvisorTranscriptProjection } from './transcript.ts'
import { estimateAdvisorTokens, type AdvisorDelivery } from './compression.ts'
import { textOfBlock } from '../quoted-message.ts'
import type { AdvisorInjectionCheckpoint, AdvisorInjectionStore } from './context-injection-store.ts'

export const ADVISOR_SUBAGENT_NAME = 'advisor'
export const ADVISOR_SUBAGENT_LABEL = '顾问'
export const ADVISOR_SUBAGENT_PRESET = 'dsh-tools-advisor'

// run_code 是 PTC 根入口，DSH 禁止把它写入程序内工具的 allow 列表
export function advisorSubagentAllowedToolNames(platform: string = process.platform, gitBash = false): readonly string[] {
  const shell = platform === 'win32' && !gitBash ? 'pwsh' : 'bash'
  return ['read', 'read_image', 'glob', 'grep', 'web_search', 'web_fetch', 'apply_patch', shell]
}

export function filterAdvisorSubagentTools<T extends { readonly name?: unknown }>(tools: readonly T[]): T[] {
  return tools.filter(tool => tool.name === RUN_CODE_NAME)
}

function filterAdvisorSdkTools(text: string, keep: (name: string, binding: string) => boolean, keepBashExample: boolean): string {
  if (!keepBashExample) {
    text = text.replace(/ When no separate `bash` schema is supplied, .*\n\n`run_code\(.*\)`/, '')
  }

  // 0.4 将工具拆成独立的标题、可选描述和签名块。标题会折叠空白，以实际绑定为准。
  const section = /(?:^|\n\n)Available `run_code` tool `(.*)`:\n(?:\n.*\n)?```ts\n(tools.*?): \(args: [\s\S]*?\n```(?=\n|$)/g
  text = text.replace(section, (block, name: string, binding: string) => keep(name, binding) ? block : '')

  // 0.3 把参数和返回值分别放在两张类型表中。
  return text.replace(/^(interface Tool(?:Args|Output)Map \{)\n([\s\S]*?)^\}/gm, (_, header: string, body: string) => {
    const members = body.replace(
      /^(?:  \/\*\* .* \*\/\n)?  ([\w$]+|".*?"): .*\n(?:    .*\n|  \}.*\n)*/gm,
      (member, name: string) => keep(name, `tools.${name}`) ? member : '',
    )
    return members ? `${header}\n${members}}` : `${header}}`
  })
}

// 自身作用域的工具不受 restrict 影响，需连同说明一起从原生 SDK 中移除。调用仍由 guard 校验。
export function filterAdvisorSdk(text: string, allow: readonly string[]): string {
  return filterAdvisorSdkTools(text, (name, binding) => allow.includes(name) && binding === `tools.${name}`, allow.includes('bash'))
}

export function filterAdvisorSdkTool(text: string, hiddenToolName: string): string {
  return filterAdvisorSdkTools(text, (name, binding) => name !== hiddenToolName && binding !== `tools.${hiddenToolName}`, true)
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
      // complete 会丢弃原生 PTC 注册表生成的 SDK 和调用说明
      { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: `${ADVISOR_SYSTEM_PROMPT}\n\n${ADVISOR_PTC_GUIDANCE}` } },
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs', config: { read: true, readImage: true, write: false, edit: false, applyPatch: true } },
      { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
      { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { search: true, fetch: true, searchTimeoutMs: 60000 } },
      { id: 'tool-registry-ptc', name: '@deepseek-ai/dsh-tool-registry-ptc' },
      { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: process.platform === 'win32', config: { enableRunInBackground: false } },
      { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: process.platform !== 'win32', config: { enableRunInBackground: false } },
      {
        id: 'compaction',
        name: 'cordis:group',
        group: true,
        isolate: { compaction: true, toolResultPruner: true },
        config: [
          {
            id: 'compaction-basic',
            name: '@deepseek-ai/dsh-compaction-basic',
            config: {
              thresholdRatio: 0.9,
              // DSH already reserves routed output; extra default headroom would move the trigger far below 90%.
              headroomTokens: 0,
              // Required with zero headroom; this only caps the summarization response.
              maxTokens: 65536,
              auto: true,
            },
          },
          { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
          {
            id: 'tool-result-pruner',
            name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
            config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
          },
        ],
      },
    ],
  }
}
type RecordLike = Record<string, unknown>

export interface AdvisorSubagentInput {
  question: string
  focusKind: AdvisorFocus
  language: ProgressUpdateLanguage
  project: (signal: AbortSignal, child?: {
    id: string
    checkpoint?: AdvisorInjectionCheckpoint
    historyTokens?: () => Promise<number>
  }) => Promise<AdvisorDelivery>
  route: AdvisorRoute
  timeoutMs: number
}

export interface AdvisorSubagentRuntime {
  listDescendants(rootSessionId: string, signal?: AbortSignal): Promise<readonly RecordLike[]>
  startActivation(spec: RecordLike): Promise<AdvisorSubagentActivation>
  sendMessage(sender: unknown, targetId: string, content: ContentBlock[], options: { signal: AbortSignal }): Promise<unknown>
  selectModel?(childId: string, selection: AdvisorRoute, authority: { kind: 'ancestor'; agent: unknown }, signal: AbortSignal): Promise<unknown>
  interrupt?(targetSessionId: string, authority: { kind: 'ancestor'; agent: unknown }): void
}

export interface AdvisorSubagentActivation {
  childId: string
  name?: string
  result: Promise<AdvisorSubagentResult>
  dispose?(): Promise<void>
}

export type AdvisorSubagentStartOutcome =
  | { kind: 'started'; childId: string; completion: Promise<AdvisorResult> }
  | { kind: 'unavailable'; result: AdvisorResult }

export interface AdvisorSubagentResult {
  output?: readonly ContentBlock[]
  stopReason?: string
  diagnostic?: string
}

function record(value: unknown): RecordLike {
  return typeof value === 'object' && value !== null ? value as RecordLike : {}
}

export function renderAdvisorSubagentMessage(input: AdvisorSubagentInput, transcript: AdvisorDelivery): string {
  return [
    input.question,
    advisorFocusDirective(input.focusKind),
    advisorLanguageDirective(input.language),
    transcript.document,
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
    const cached = this.injections.get(sessionId)
    if (cached !== undefined) return cached
    if (this.injectionStore !== undefined) {
      try {
        const stored = await this.injectionStore.state(sessionId)
        if (stored !== undefined) {
          this.injections.set(sessionId, stored)
          return stored
        }
      } catch { /* Fall back to this process's accepted delivery memory. */ }
    }
    return undefined
  }

  private async rememberInjection(sessionId: string, childId: string, transcript: AdvisorTranscriptProjection): Promise<void> {
    const previous = this.injections.get(sessionId)
    const sameChild = previous?.childId === childId
    const next: AdvisorInjectionCheckpoint = {
      childId,
      messageIds: [...new Set([...(sameChild ? previous.messageIds : []), ...transcript.includedMessageIds])],
      toolCallIds: [...new Set([...(sameChild ? previous.toolCallIds : []), ...transcript.includedToolCallIds])],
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

  private async historyTokens(childId: string): Promise<number> {
    const id = SessionId(childId)
    const session = this.ctx.sessions?.get(id)
    const meter = this.ctx.get('tokenMeter')
    if (session && meter) return meter.measure(session).totalTokens

    // 冷会话只读当前有效消息，不为估算唤醒顾问，也不把已压缩的历史计入窗口
    const messages = session?.deriveMessages() ?? (await this.ctx.sessionQuery?.readSurface(id))?.events.map(event => deriveEventMessage(event))
    if (!messages) return 0
    let tokens = 2048
    for (const message of messages) {
      if (message) tokens += estimateAdvisorTokens(JSON.stringify(message.content)) + 4
    }
    return tokens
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

  private monitorCompletion(
    completion: Promise<AdvisorResult>,
    cancel: () => void,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<AdvisorResult> {
    let ended = false
    const stop = (): void => {
      if (ended) return
      ended = true
      try { cancel() } catch { /* The runtime may already have settled the child. */ }
    }
    const timer = setTimeout(stop, timeoutMs)
    timer.unref?.()
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    return completion.then((result) => {
      ended = true
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      return result
    })
  }

  private async startExisting(runtime: AdvisorSubagentRuntime, parent: unknown, parentSessionId: string, childId: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorSubagentStartOutcome> {
    const checkpoint = await this.injectedContext(parentSessionId)
    const transcript = await input.project(signal, {
      id: childId, checkpoint: checkpoint?.childId === childId ? checkpoint : undefined,
      historyTokens: () => this.historyTokens(childId),
    })
    const text = renderAdvisorSubagentMessage(input, transcript)
    const before = this.usage(childId)
    const waiting = this.waitForEnd(childId, new AbortController().signal)
    try {
      await this.withInternalPreset(async () => {
        if (runtime.selectModel !== undefined) {
          await runtime.selectModel(childId, input.route, { kind: 'ancestor', agent: parent }, signal)
        }
        await runtime.sendMessage(parent, childId, [{ type: 'text', text }], { signal })
      })
      await this.rememberInjection(parentSessionId, childId, transcript)
      const completion = waiting.promise.then((info) => {
        const usage = subtractUsage(this.usage(childId), before)
        return this.resultOf(input.route, info['lastAssistantMessage'], info['stopReason'], undefined, usage)
      }).catch((error: unknown) => unavailable(input.route, error instanceof Error ? error.message : String(error)))
      return {
        kind: 'started', childId,
        completion: this.monitorCompletion(completion, () => runtime.interrupt?.(childId, { kind: 'ancestor', agent: parent }), input.timeoutMs, signal),
      }
    } catch (error) {
      waiting.cancel()
      if (signal.aborted) return { kind: 'unavailable', result: { status: 'cancelled', advice: '', advisor: input.route, detail: '顾问咨询已取消。' } }
      return { kind: 'unavailable', result: unavailable(input.route, error instanceof Error ? error.message : String(error)) }
    }
  }

  private async startFresh(runtime: AdvisorSubagentRuntime, parent: unknown, parentSessionId: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorSubagentStartOutcome> {
    const childId = randomUUID()
    const transcript = await input.project(signal, { id: childId })
    const text = renderAdvisorSubagentMessage(input, transcript)
    let activation: AdvisorSubagentActivation
    try {
      activation = await this.withInternalPreset(() => runtime.startActivation({
        provider: 'spawn', parent, agentPreset: ADVISOR_SUBAGENT_PRESET, name: ADVISOR_SUBAGENT_NAME,
        label: ADVISOR_SUBAGENT_LABEL, prompt: [{ type: 'text', text }], delivery: 'parent',
        childId, signal,
        agentOptions: {
          provider: input.route.provider, model: input.route.model,
          ...(input.route.reasoningEffort === undefined ? {} : { reasoningEffort: input.route.reasoningEffort }),
        },
      }))
    } catch (error) {
      if (signal.aborted) return { kind: 'unavailable', result: { status: 'cancelled', advice: '', advisor: input.route, detail: '顾问咨询已取消。' } }
      return { kind: 'unavailable', result: unavailable(input.route, error instanceof Error ? error.message : String(error)) }
    }
    await this.rememberInjection(parentSessionId, childId, transcript)
    const completion = activation.result.then(
      result => this.resultOf(input.route, result.output, result.stopReason, result.diagnostic, this.usage(childId)),
      (error: unknown) => unavailable(input.route, error instanceof Error ? error.message : String(error)),
    )
    const cancel = (): void => {
      if (activation.dispose !== undefined) void activation.dispose().catch(() => undefined)
      else runtime.interrupt?.(childId, { kind: 'ancestor', agent: parent })
    }
    return { kind: 'started', childId, completion: this.monitorCompletion(completion, cancel, input.timeoutMs, signal) }
  }

  /** Start one advisor activation and return before its result settles. */
  async start(parent: unknown, parentSessionId: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorSubagentStartOutcome> {
    const runtime = this.runtime()
    if (runtime === undefined) return { kind: 'unavailable', result: unavailable(input.route, '当前 DSH 未提供子代理服务，无法启动顾问子代理。') }
    try {
      let children: readonly RecordLike[]
      try { children = await runtime.listDescendants(parentSessionId, signal) }
      catch (error) { return { kind: 'unavailable', result: unavailable(input.route, error instanceof Error ? error.message : String(error)) } }
      const found = children.filter((entry) => entry['kind'] !== 'diagnostic' && entry['depth'] === 1 && entry['name'] === ADVISOR_SUBAGENT_NAME)
      if (found.length > 1) return { kind: 'unavailable', result: unavailable(input.route, '发现多个名为 advisor 的子代理，无法保持顾问唯一。') }
      if (found.length === 1) {
        const child = found[0]!
        if (child['mode'] !== 'continuable') return { kind: 'unavailable', result: unavailable(input.route, '同名 advisor 子代理不是可继续的顾问子代理。') }
        return await this.startExisting(runtime, parent, parentSessionId, String(child['id']), input, signal)
      }
      return await this.startFresh(runtime, parent, parentSessionId, input, signal)
    } catch (error) {
      return { kind: 'unavailable', result: unavailable(input.route, error instanceof Error ? error.message : String(error)) }
    }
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
  private async consultExisting(runtime: AdvisorSubagentRuntime, parent: unknown, parentSessionId: string, childId: string, input: AdvisorSubagentInput, signal: AbortSignal): Promise<AdvisorResult> {
    const checkpoint = await this.injectedContext(parentSessionId)
    const transcript = await input.project(signal, {
      id: childId, checkpoint: checkpoint?.childId === childId ? checkpoint : undefined,
      historyTokens: () => this.historyTokens(childId),
    })
    const text = renderAdvisorSubagentMessage(input, transcript)
    const before = this.usage(childId)
    const waiting = this.waitForEnd(childId, signal)
    try {
      await this.withInternalPreset(async () => {
        if (runtime.selectModel !== undefined) {
          await runtime.selectModel(childId, input.route, { kind: 'ancestor', agent: parent }, signal)
        }
        await runtime.sendMessage(parent, childId, [{ type: 'text', text }], { signal })
      })
      await this.rememberInjection(parentSessionId, childId, transcript)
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
      if (found.length === 1) {
        const child = found[0]!
        if (child['mode'] !== 'continuable') return unavailable(input.route, '同名 advisor 子代理不是可继续的顾问子代理。')
        return await this.consultExisting(runtime, parent, parentSessionId, String(child['id']), input, gateway.signal)
      }
      const childId = randomUUID()
      const transcript = await input.project(gateway.signal, { id: childId })
      const text = renderAdvisorSubagentMessage(input, transcript)
      let activation: AdvisorSubagentActivation
      try {
        activation = await this.withInternalPreset(() => runtime.startActivation({
          provider: 'spawn', parent, agentPreset: ADVISOR_SUBAGENT_PRESET, name: ADVISOR_SUBAGENT_NAME,
          label: ADVISOR_SUBAGENT_LABEL, prompt: [{ type: 'text', text }], delivery: 'caller',
          childId, signal: gateway.signal,
          agentOptions: {
            provider: input.route.provider, model: input.route.model,
            ...(input.route.reasoningEffort === undefined ? {} : { reasoningEffort: input.route.reasoningEffort }),
          },
        }))
      } catch (error) { return unavailable(input.route, error instanceof Error ? error.message : String(error)) }
      await this.rememberInjection(parentSessionId, childId, transcript)
      const result = await activation.result
      const usage = this.usage(childId)
      return this.resultOf(input.route, result.output, result.stopReason, result.diagnostic, usage)
    } finally { gateway.dispose() }
  }
}
