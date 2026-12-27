import type { Context } from '@deepseek-ai/cordis'
import type { LlmCallConfig, StreamChunk } from '@deepseek-ai/dsh-llm'
import { optimizerModelOf, type OptimizerModel } from '../../shared/prompt-optimizer.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap { 'work-history-compression': true; 'memory-research': true; 'memory-maintenance': true }
}

interface MemoryModelAgent {
  readonly model?: { readonly current?: () => { readonly provider?: unknown; readonly model?: unknown; readonly reasoningEffort?: unknown } | undefined }
  readonly session?: { readonly requestHeader?: () => { readonly config?: { readonly provider?: unknown; readonly model?: unknown; readonly reasoningEffort?: unknown } } | undefined }
}
interface MemoryModelAgents { get?(id: string): MemoryModelAgent | undefined }
interface MemoryDefaultModel {
  currentSelection?(): { readonly provider?: unknown; readonly model?: unknown; readonly reasoningEffort?: unknown }
}

export function memoryModelRoute(ctx: Context, caller: unknown): LlmCallConfig | undefined {
  const agent = typeof caller === 'string'
    ? (ctx.get('agents') as MemoryModelAgents | undefined)?.get?.(caller)
    : caller as MemoryModelAgent | undefined
  const candidates = [agent?.model?.current?.(), agent?.session?.requestHeader?.()?.config]
  for (const candidate of candidates) {
    if (candidate === undefined) continue
    const provider = typeof candidate.provider === 'string' ? candidate.provider : ''
    const model = typeof candidate.model === 'string' ? candidate.model : ''
    if (provider === '' || model === '') continue
    const reasoningEffort = typeof candidate.reasoningEffort === 'string' && candidate.reasoningEffort !== '' ? candidate.reasoningEffort : undefined
    return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as LlmCallConfig['reasoningEffort'] }) }
  }
  return undefined
}

/**
 * 解析记忆相关调用使用的模型：显式配置优先，其次当前会话模型，最后默认模型。
 * 显式配置会校验模型目录和思考强度；会话与默认模型已经是当前运行选择，直接使用。
 */
export async function resolveMemoryModelRoute(ctx: Context, options: {
  readonly configured?: OptimizerModel
  readonly caller?: unknown
  readonly signal: AbortSignal
}): Promise<LlmCallConfig | undefined> {
  const { signal } = options
  signal.throwIfAborted()
  const configured = optimizerModelOf(options.configured)
  if (configured !== undefined && await ctx.llm.isModelInCatalog(configured.provider, configured.model)) {
    signal.throwIfAborted()
    if (configured.reasoningEffort === undefined) return { provider: configured.provider, model: configured.model }
    const info = await ctx.llm.resolveModelInfo(configured.provider, configured.model, signal)
    signal.throwIfAborted()
    const effort = info.reasoning?.efforts.find(level => level.id === configured.reasoningEffort)
    if (effort !== undefined) return { provider: configured.provider, model: configured.model, reasoningEffort: effort.id }
  }
  const sessionRoute = memoryModelRoute(ctx, options.caller)
  if (sessionRoute !== undefined) return sessionRoute
  const defaultModel = ctx.get('agentDefaultModel') as MemoryDefaultModel | undefined
  const fallback = defaultModel?.currentSelection?.()
  if (fallback === undefined) return undefined
  const provider = typeof fallback.provider === 'string' ? fallback.provider.trim() : ''
  const model = typeof fallback.model === 'string' ? fallback.model.trim() : ''
  if (provider === '' || model === '') return undefined
  const reasoningEffort = typeof fallback.reasoningEffort === 'string' && fallback.reasoningEffort !== '' ? fallback.reasoningEffort : undefined
  return { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort: reasoningEffort as LlmCallConfig['reasoningEffort'] }) }
}

// 独立请求只传入本次需要的记忆，不继承主会话消息、工具或会话标识
export async function requestMemoryModel(ctx: Context, route: LlmCallConfig, options: {
  purpose: 'work-history-compression' | 'memory-research' | 'memory-maintenance'
  system: string
  input: unknown
  maxTokens: number
  signal: AbortSignal
}): Promise<string | undefined> {
  const { purpose, system, input, maxTokens, signal } = options
  signal.throwIfAborted()
  const stream: AsyncIterable<StreamChunk> = ctx.llm.stream({
    provider: route.provider, model: route.model,
    ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    purpose,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(input) }] }],
    tools: [],
    maxTokens,
    signal,
  })
  const text = new Map<number, string>()
  let completed = false
  for await (const chunk of stream) {
    signal.throwIfAborted()
    if (chunk.type === 'text-delta') text.set(chunk.index, (text.get(chunk.index) ?? '') + chunk.text)
    if (chunk.type === 'block-end' && chunk.block.type === 'text') text.set(chunk.index, chunk.block.text)
    if (chunk.type === 'finish') completed = chunk.reason.kind === 'stop'
  }
  if (!completed) return undefined
  return [...text.values()].join('').trim()
}
