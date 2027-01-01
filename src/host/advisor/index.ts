import type { IncomingMessage, ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { ContentBlock, GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import type { Session, SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { isSameOriginMutation } from '../same-origin.ts'
import {
  CONSULT_ADVISOR_TOOL_NAME, ADVISOR_STATE_PATH, ADVISOR_TOOL_TIMEOUT_MS,
  type AdvisorResult, type AdvisorRoute, type AdvisorStateDto,
} from '../../shared/advisor-contracts.ts'
import { isSameAdvisorModel } from '../../shared/advisor-model-match.ts'
import { ADVISOR_TOOL_DESCRIPTION, advisorFocusOf, formatAdvisorEvidence } from './prompt.ts'
import { PROGRESS_UPDATE_LANGUAGES, type ProgressUpdateLanguage } from './language.ts'
import { firstAvailableAdvisorRoute } from './catalog-route.ts'
import { AdvisorSelectionStore, type AdvisorDefaults } from './selection-store.ts'
import { omitCoveredCheckpoints, projectAdvisorTranscript } from './transcript.ts'
import { AdvisorContextError, prepareAdvisorDelivery, type MainSummaryReplay } from './compression.ts'
import { requestAdvisor, type AdvisorLlm, type AdvisorModelInfo } from './request.ts'
import { removeToolVisibility, setToolVisibility } from './tool-visibility.ts'
import { ADVISOR_SUBAGENT_PRESET, AdvisorSubagentExecutor, advisorSubagentAllowedToolNames, filterAdvisorSdk, filterAdvisorSdkTool, filterAdvisorSubagentTools, type AdvisorSubagentInput } from './subagent.ts'
import { AdvisorInjectionStore } from './context-injection-store.ts'
import { advisorSelectionFromConfig, registerAdvisorSettingsRoute } from './settings-route.ts'

export function describeAdvisorResult(result: AdvisorResult): string {
  const route = result.advisor === undefined ? '' : `\n顾问：${result.advisor.provider}/${result.advisor.model}`
  if (result.status === 'started') {
    return `${result.detail ?? '顾问咨询已启动，当前回合已结束，等待顾问结算消息后再继续。'}（activation ${result.activationId ?? ''}）${route}`
  }
  if (result.status === 'disabled' || result.status === 'unconfigured' || result.status === 'unavailable'
    || result.status === 'cancelled') {
    return `${result.detail ?? `顾问状态：${result.status}`}${route}`
  }
  const usage = result.usage === undefined
    ? ''
    : `\n用量：输入 ${result.usage.inputTokens ?? 0} token，输出 ${result.usage.outputTokens ?? 0} token。`
  // A consultation without advice can still spend tokens; show them so an output
  // limit, not the model's judgment, is visible.
  if (result.status === 'declined' || result.status === 'empty-output') return `${result.detail ?? `顾问状态：${result.status}`}${route}${usage}`
  const silent = result.advice.trim() === ''
  const truncated = result.status === 'truncated' && !silent ? '\n[顾问输出已在 token 上限处截断。]' : ''
  const detail = result.detail === undefined ? '' : `\n${result.detail}`
  return `${silent ? result.detail ?? '顾问未返回建议。' : result.advice}${truncated}${detail}${route}${usage}`
}

const ADVISOR_OUTPUT = {
  schema: { type: 'json' },
  render: (_args: unknown, value: JsonValue): ContentBlock[] => {
    const result = value as unknown as AdvisorResult
    return [{ type: 'text', text: describeAdvisorResult(result) }]
  },
} as const

interface AdvisorTools {
  restrict?(filter: { allow?: readonly string[]; deny?: readonly string[] }): () => void
}

interface AdvisorAgent {
  id?: unknown
  options?: { readonly subagentDepth?: number }
  ctx?: { tools?: AdvisorTools; fiber?: { readonly isReady?: boolean } }
  model?: { current?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | undefined }
  session?: {
    id?: unknown
    header?: SessionHeader
    readEvents?: Session['readEvents']
    deriveMessages?: () => Parameters<typeof projectAdvisorTranscript>[0]
    requestHeader?: () => { config?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown }; tools?: GenerateOptions['tools'] } | undefined
    toolHistory?: () => GenerateOptions['toolHistory']
  }
}

function isMainAgent(input: unknown): boolean {
  const agent = input as AdvisorAgent | undefined
  if (!agent?.session) return false
  // 侧对话和回退会话也有 parentSession，不能据此判断委派关系
  const header = agent.session.header
  return header?.origin !== 'subagent' && header?.agentPreset !== ADVISOR_SUBAGENT_PRESET
    && (header?.delegationDepth ?? 0) === 0 && (agent.options?.subagentDepth ?? 0) === 0
}

function advisorIdentityOf(input: unknown): { id: string } {
  if (typeof input !== 'object' || input === null) return { id: '' }
  const record = input as Record<string, unknown>
  const session = typeof record['session'] === 'object' && record['session'] !== null
    ? record['session'] as Record<string, unknown>
    : record
  const id = String(session['id'] ?? record['id'] ?? '')
  return { id }
}

/** The child id carried only by DSH's own continuable-subagent settlement notices. */
export function advisorSettlementChildIdOf(message: unknown): string | undefined {
  if (typeof message !== 'object' || message === null) return undefined
  const source = (message as { source?: unknown }).source
  if (typeof source !== 'object' || source === null) return undefined
  const value = source as Record<string, unknown>
  return value['kind'] === 'subagent-settled' && typeof value['senderSessionId'] === 'string'
    ? value['senderSessionId']
    : undefined
}

/** Remove only DSH's automatic settlement notices for this advisor child. */
export function withoutAdvisorSettlementMessages<T extends { source?: unknown }>(messages: readonly T[], childId: string): T[] {
  return messages.filter((message) => advisorSettlementChildIdOf(message) !== childId)
}

interface AdvisorToolScope {
  allow: readonly string[]
  release: () => void
}

const advisorToolScopes = new WeakMap<object, AdvisorToolScope>()

export function advisorSubagentToolRestriction(agent: unknown): (() => void) | undefined {
  const candidate = agent as AdvisorAgent | undefined
  if (candidate?.session?.header?.agentPreset !== ADVISOR_SUBAGENT_PRESET) return undefined
  const tools = candidate.ctx?.tools
  if (typeof tools?.restrict !== 'function') return undefined
  const allow = advisorSubagentAllowedToolNames()
  const scope = { allow, release: tools.restrict({ allow }) }
  advisorToolScopes.set(candidate, scope)
  return () => {
    if (advisorToolScopes.get(candidate) === scope) advisorToolScopes.delete(candidate)
    scope.release()
  }
}

// DSH 拒绝尚未注册的 allow 名称；两条限制取交集，需先装好新白名单再释放旧白名单
export function useAdvisorGitBash(agent: Agent): () => void {
  const scope = advisorToolScopes.get(agent)
  if (!scope) throw new Error('顾问工具白名单尚未就绪')
  const replace = (allow: readonly string[]): void => {
    const release = scope.release
    scope.release = agent.ctx.tools.restrict({ allow })
    scope.allow = allow
    release()
  }
  const original = scope.allow
  replace(advisorSubagentAllowedToolNames('win32', true))
  return () => {
    if (advisorToolScopes.get(agent) === scope) replace(original)
  }
}

/** Filter the completed assembly: tools are attached after the system-prompt waterfall. */
export function installAdvisorAssemblyToolFilter(
  ctx: Context,
  isAdvisor: (agent: unknown) => boolean,
  isMainBlocked?: (agent: unknown, modelSelection?: { readonly model?: unknown }) => boolean,
): () => void {
  let service: { assemble?: unknown } | undefined
  try {
    const traced = (ctx as unknown as { systemPrompt?: unknown }).systemPrompt as Record<PropertyKey, unknown> | undefined
    service = (traced?.[Symbol.for('cordis.original')] ?? traced) as { assemble?: unknown } | undefined
  } catch { return () => {} }
  if (service === undefined) return () => {}
  const original = service.assemble
  if (typeof original !== 'function') return () => {}
  const owned = Object.hasOwn(service, 'assemble')
  const patched = async (context?: { agent?: unknown; modelSelection?: { readonly model?: unknown } }): Promise<unknown> => {
    const assembly = await original.call(service, context) as { tools?: readonly { readonly name?: unknown }[] } | null | undefined
    if (!Array.isArray(assembly?.tools)) return assembly
    const advisor = isAdvisor(context?.agent)
    if (!advisor && isMainAgent(context?.agent) && isMainBlocked?.(context?.agent, context?.modelSelection) !== true) return assembly
    const tools = advisor
      ? filterAdvisorSubagentTools(assembly.tools)
      : assembly.tools.filter((tool) => tool.name !== CONSULT_ADVISOR_TOOL_NAME)
    return tools.length === assembly.tools.length ? assembly : { ...assembly, tools }
  }
  try { service.assemble = patched } catch { return () => {} }
  return () => {
    if (service?.assemble !== patched) return
    if (owned) service.assemble = original
    else delete service.assemble
  }
}

/**
 * Cache the effective switch per session for synchronous visibility; refreshed on
 * Agent creation and whenever the state route changes a switch.
 */
interface AdvisorObservation {
  readonly sessionId: string
  readonly enabled: boolean
  readonly selection?: AdvisorStateDto['selection']
}

export function createAdvisorVisibility(
  store: AdvisorSelectionStore,
  configuredSelection?: () => AdvisorStateDto['selection'] | undefined,
) {
  const enabled = new Map<string, boolean>()
  const selections = new Map<string, AdvisorStateDto['selection']>()
  const revisions = new Map<string, number>()
  const remember = (state: Pick<AdvisorStateDto, 'sessionId' | 'enabled'> & { readonly selection?: AdvisorStateDto['selection'] }): void => {
    revisions.set(state.sessionId, (revisions.get(state.sessionId) ?? 0) + 1)
    enabled.set(state.sessionId, state.enabled)
    // 显式配置随时由 configuredSelection 读取；这里只缓存没有显式配置时的目录回退结果
    if ('selection' in state && configuredSelection?.() === undefined) selections.set(state.sessionId, state.selection ?? null)
  }
  const currentSelectionOf = (sessionId: string): AdvisorStateDto['selection'] => {
    const configured = configuredSelection?.()
    return configured !== undefined ? configured : selections.get(sessionId) ?? null
  }
  const isBlockedBySameModel = (agent: unknown, mainModel?: string | null): boolean => {
    const identity = advisorIdentityOf(agent)
    if (!isMainAgent(agent) || enabled.get(identity.id) !== true) return false
    return isSameAdvisorModel(mainModel ?? selectedMainModelOf(agent as AdvisorAgent), currentSelectionOf(identity.id)?.model)
  }
  return {
    remember,
    isBlockedBySameModel,
    isVisible: (agent: unknown): boolean => isMainAgent(agent) && enabled.get(advisorIdentityOf(agent).id) === true && !isBlockedBySameModel(agent),
    commit: (observation: AdvisorObservation): void => {
      remember(observation)
    },
    /**
     * Read one Agent's effective state without mutating the shared cache. The caller
     * commits the snapshot only after its lifecycle generation still matches, so a
     * stale read cannot advertise the tool for a newer state.
     */
    async observe(agent: unknown): Promise<AdvisorObservation | undefined> {
      const identity = advisorIdentityOf(agent)
      if (!isMainAgent(agent)) return { sessionId: identity.id, enabled: false }
      const revision = revisions.get(identity.id) ?? 0
      try {
        const state = await store.state(identity.id)
        // A newer switch owns the cache; this read must not report or write its value.
        if ((revisions.get(identity.id) ?? 0) !== revision) return undefined
        return { sessionId: identity.id, enabled: state.enabled, selection: state.selection }
      } catch {
        // A broken preference read must not advertise a tool that may be disabled.
        if ((revisions.get(identity.id) ?? 0) !== revision) return undefined
        return { sessionId: identity.id, enabled: false }
      }
    },
    clear(): void {
      enabled.clear()
      selections.clear()
      revisions.clear()
    },
    forget(sessionIds: readonly string[]): void {
      for (const sessionId of sessionIds) {
        enabled.delete(sessionId)
        selections.delete(sessionId)
        revisions.delete(sessionId)
      }
    },
  }
}

export interface AdvisorHostConfig {
  advisorFeatureEnabled?: unknown
  advisorDefaultEnabled?: unknown
  advisorModelRoute?: unknown
  advisorProvider?: unknown
  advisorModel?: unknown
  advisorReasoningEffort?: unknown
  advisorTimeoutMs?: unknown
  advisorMaxRetries?: unknown
  advisorLanguage?: unknown
}

function value<T>(input: unknown, fallback: T): T {
  const resolved = typeof input === 'object' && input !== null && 'get' in input && typeof (input as { get?: unknown }).get === 'function'
    ? (input as { get: () => unknown }).get() : input
  return (resolved ?? fallback) as T
}

function progressLanguageOf(config: AdvisorHostConfig): ProgressUpdateLanguage {
  const language = value(config.advisorLanguage, 'auto')
  return typeof language === 'string' && (PROGRESS_UPDATE_LANGUAGES as readonly string[]).includes(language)
    ? language as ProgressUpdateLanguage
    : 'auto'
}

function mainRouteOf(agent: AdvisorAgent | undefined): AdvisorRoute | null {
  const config = agent?.session?.requestHeader?.()?.config
  const provider = typeof config?.provider === 'string' ? config.provider : ''
  const model = typeof config?.model === 'string' ? config.model : ''
  const reasoningEffort = typeof config?.reasoningEffort === 'string' && config.reasoningEffort !== '' ? config.reasoningEffort : undefined
  return provider === '' || model === '' ? null : { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) }
}

function selectedMainModelOf(agent: AdvisorAgent | undefined): string | undefined {
  try {
    const selected = agent?.model?.current?.()?.model
    if (typeof selected === 'string' && selected.trim() !== '') return selected
  } catch { /* Agent 模型读取失败时继续使用最近请求配置 */ }
  return mainRouteOf(agent)?.model
}

interface PreparedConsultation {
  route: AdvisorRoute
  messages: readonly Message[]
  info?: AdvisorModelInfo
  question: string
  timeoutMs: number
  maxRetries: number
  language: ProgressUpdateLanguage
  focusKind: ReturnType<typeof advisorFocusOf>
}

type Preparation = { result: AdvisorResult } | { prepared: PreparedConsultation }

export class AdvisorService {
  readonly selections: AdvisorSelectionStore
  private readonly llm: AdvisorLlm
  private readonly languageOf: () => ProgressUpdateLanguage
  private readonly subagent: AdvisorSubagentExecutor | undefined
  private readonly startingSessions = new Set<string>()

  /** Drop process-local bookkeeping after the Host confirms the Session was deleted. */
  forgetSession(sessionId: string): void {
    this.startingSessions.delete(sessionId)
    this.consultationQueues.delete(sessionId)
  }

  constructor(
    selections: AdvisorSelectionStore,
    llm: AdvisorLlm,
    languageOf: () => ProgressUpdateLanguage = () => 'auto',
    subagent?: AdvisorSubagentExecutor,
  ) {
    this.selections = selections
    this.llm = llm
    this.languageOf = languageOf
    this.subagent = subagent
  }

  private async prepare(
    args: { question: string; focus?: string; evidence?: string },
    session: NonNullable<AdvisorAgent['session']>,
    sessionId: string,
    mainModel: string | null,
    signal: AbortSignal,
  ): Promise<Preparation> {
    const state = await this.selections.state(sessionId)
    if (!state.enabled) return { result: { status: 'disabled', advice: '', detail: '当前对话未启用顾问。' } }
    if (state.selection === null) return { result: { status: 'unconfigured', advice: '', detail: '请先在插件「工具箱」的配置页选择顾问模型。' } }
    const selection = state.selection
    if (isSameAdvisorModel(mainModel, selection.model)) {
      return { result: { status: 'disabled', advice: '', advisor: selection, detail: '顾问与主会话当前使用同一模型，已自动禁用顾问。' } }
    }
    const info = await this.llm.resolveModelInfo(selection.provider, selection.model, signal).catch(() => undefined)
    const messages = session.deriveMessages!()
    const language = this.languageOf()
    const focusKind = advisorFocusOf(args.focus)
    const focus = `Review focus: ${focusKind}\nQuestion: ${args.question}`
    const evidence = formatAdvisorEvidence(args.evidence)
    const question = evidence === null ? focus : `${focus}\n\n${evidence}`
    return {
      prepared: {
        route: selection, messages, info, question,
        timeoutMs: state.limits.timeoutMs, maxRetries: state.limits.maxRetries,
        language, focusKind,
      },
    }
  }

  private readonly consultationQueues = new Map<string, Promise<void>>()

  private async withConsultationLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.consultationQueues.get(sessionId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(operation)
    const settled = current.then(() => undefined, () => undefined)
    this.consultationQueues.set(sessionId, settled)
    void settled.finally(() => {
      if (this.consultationQueues.get(sessionId) === settled) this.consultationQueues.delete(sessionId)
    })
    return current
  }

  async consult(args: { question: string; focus?: string; evidence?: string }, agentInput: unknown, signal: AbortSignal): Promise<AdvisorResult> {
    const agent = agentInput as AdvisorAgent | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    if (sessionId === '' || typeof agent?.session?.deriveMessages !== 'function') {
      return { status: 'unavailable', advice: '', detail: '顾问需要处于活动状态的智能体会话。' }
    }
    if (!isMainAgent(agent)) return { status: 'unavailable', advice: '', detail: '只有主代理可以咨询顾问。' }
    return await this.withConsultationLock(sessionId, () => this.consultSession(args, agentInput, signal))
  }

  /**
   * Start one advisor activation and return at inbox acceptance. The runtime
   * delivers the result later as a parent settlement message.
   */
  async startConsultation(args: { question: string; focus?: string; evidence?: string }, agentInput: unknown, signal: AbortSignal): Promise<AdvisorResult> {
    const agent = agentInput as AdvisorAgent | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    if (sessionId === '' || typeof agent?.session?.deriveMessages !== 'function') {
      return { status: 'unavailable', advice: '', detail: '顾问需要处于活动状态的智能体会话。' }
    }
    if (!isMainAgent(agent)) return { status: 'unavailable', advice: '', detail: '只有主代理可以咨询顾问。' }
    if (this.startingSessions.has(sessionId)) {
      return { status: 'unavailable', advice: '', detail: '顾问咨询已在进行中，请等待顾问结算消息。' }
    }
    return await this.withConsultationLock(sessionId, () => this.startConsultationSession(args, agentInput, signal))
  }

  private async startConsultationSession(args: { question: string; focus?: string; evidence?: string }, agentInput: unknown, signal: AbortSignal): Promise<AdvisorResult> {
    const agent = agentInput as AdvisorAgent | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    const session = agent?.session
    if (agent === undefined || session === undefined) return { status: 'unavailable', advice: '', detail: '顾问需要处于活动状态的智能体会话。' }
    if (this.startingSessions.has(sessionId)) {
      return { status: 'unavailable', advice: '', detail: '顾问咨询已在进行中，请等待顾问结算消息。' }
    }
    const main = mainRouteOf(agent)
    const mainModel = main?.model ?? selectedMainModelOf(agent) ?? null
    const preparation = await this.prepare(args, session, sessionId, mainModel, signal)
    if ('result' in preparation) return preparation.result
    const { route, messages, info, question, timeoutMs, language, focusKind } = preparation.prepared
    const subagent = this.subagent?.runtime() === undefined ? undefined : this.subagent
    if (subagent === undefined) {
      return await this.consultSession(args, agentInput, signal)
    }
    this.startingSessions.add(sessionId)
    const active = this.selections.beginConsultation(sessionId, {
      id: randomUUID(), startedAt: Date.now(), question: args.question,
      ...(focusKind === 'other' ? {} : { focus: focusKind }),
    })
    let recorded = false
    const record = async (value: AdvisorResult): Promise<AdvisorResult> => {
      if (recorded) return value
      recorded = true
      this.startingSessions.delete(sessionId)
      const final = value.advisor !== undefined && isSameAdvisorModel(mainModel, value.advisor.model)
        ? { ...value, detail: value.detail === undefined
          ? '顾问与主模型是同一个模型，因此只会增加成本，无法提供独立视角。'
          : `${value.detail}\n顾问与主模型是同一个模型，因此只会增加成本，无法提供独立视角。` }
        : value
      await this.selections.finishConsultation(sessionId, {
        id: active.id, startedAt: active.startedAt, finishedAt: Date.now(),
        status: final.status, question: args.question,
        ...(active.focus === undefined ? {} : { focus: active.focus }),
        advice: final.advice,
        ...(final.detail === undefined ? {} : { detail: final.detail }),
        ...(final.advisor === undefined ? { advisor: route } : { advisor: final.advisor }),
        ...(final.usage === undefined ? {} : { usage: final.usage }),
      }).catch(() => undefined)
      return final
    }
    const project: AdvisorSubagentInput['project'] = async (abort, child) => {
      const checkpoint = child?.checkpoint
      const transcript = projectAdvisorTranscript(child ? withoutAdvisorSettlementMessages(messages, child.id) : messages, {
        includeImages: info?.inputModalities?.includes('image') ?? true,
        alreadyInjectedMessageIds: checkpoint?.messageIds, alreadyInjectedToolCallIds: checkpoint?.toolCallIds,
      })
      let historyTokens = 0
      try {
        if (checkpoint) await omitCoveredCheckpoints(transcript, checkpoint.messageIds, session)
        if (info?.context && child?.historyTokens) historyTokens = await child.historyTokens()
        abort.throwIfAborted()
      } catch {
        throw new AdvisorContextError('无法确认顾问上下文，请重试。')
      }
      const requestHeader = session.requestHeader?.()
      const replay: MainSummaryReplay = {
        messages: [...messages],
        ...(requestHeader?.tools === undefined ? {} : { tools: [...requestHeader.tools] }),
        ...(session.toolHistory === undefined ? {} : { toolHistory: session.toolHistory() }),
      }
      return prepareAdvisorDelivery(transcript, {
        llm: this.llm, main, route, info, question, historyTokens, signal: abort,
        replay,
      })
    }
    let started
    try {
      started = await subagent.start(agent, sessionId, { question, focusKind, language, route, timeoutMs, project }, signal)
    } catch (error) {
      return await record({ status: signal.aborted ? 'cancelled' : 'unavailable', advice: '', advisor: route,
        detail: signal.aborted ? '顾问咨询已取消。' : error instanceof Error ? error.message : String(error) })
    }
    if (started.kind === 'unavailable') return await record(started.result)
    void started.completion.then(record).catch(async (error: unknown) => {
      await record({ status: 'unavailable', advice: '', advisor: route, detail: error instanceof Error ? error.message : String(error) })
    })
    return {
      status: 'started', advice: '', advisor: route, activationId: started.childId,
      detail: 'Advisor consultation started in a separate session. This turn ends now. Do not continue, call tools, or answer the user until the advisor settlement message arrives; then treat its advice as the advisor result.',
    }
  }

  private async consultSession(args: { question: string; focus?: string; evidence?: string }, agentInput: unknown, signal: AbortSignal): Promise<AdvisorResult> {
    const agent = agentInput as AdvisorAgent | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    if (sessionId === '' || typeof agent?.session?.deriveMessages !== 'function') {
      return { status: 'unavailable', advice: '', detail: '顾问需要处于活动状态的智能体会话。' }
    }
    const session = agent.session
    const main = mainRouteOf(agent)
    const mainModel = main?.model ?? selectedMainModelOf(agent) ?? null
    const preparation = await this.prepare(args, session, sessionId, mainModel, signal)
    if ('result' in preparation) return preparation.result
    const { route, messages, info, question, timeoutMs, maxRetries, language, focusKind } = preparation.prepared
    const active = this.selections.beginConsultation(sessionId, {
      id: randomUUID(), startedAt: Date.now(), question: args.question,
      ...(focusKind === 'other' ? {} : { focus: focusKind }),
    })
    const record = async (value: AdvisorResult): Promise<AdvisorResult> => {
      await this.selections.finishConsultation(sessionId, {
        id: active.id, startedAt: active.startedAt, finishedAt: Date.now(),
        status: value.status, question: args.question,
        ...(active.focus === undefined ? {} : { focus: active.focus }),
        advice: value.advice,
        ...(value.detail === undefined ? {} : { detail: value.detail }),
        ...(value.advisor === undefined ? { advisor: route } : { advisor: value.advisor }),
        ...(value.usage === undefined ? {} : { usage: value.usage }),
      }).catch(() => undefined)
      return value
    }
    const project: AdvisorSubagentInput['project'] = async (abort, child) => {
      const checkpoint = child?.checkpoint
      const transcript = projectAdvisorTranscript(child ? withoutAdvisorSettlementMessages(messages, child.id) : messages, {
        includeImages: info?.inputModalities?.includes('image') ?? true,
        alreadyInjectedMessageIds: checkpoint?.messageIds, alreadyInjectedToolCallIds: checkpoint?.toolCallIds,
      })
      let historyTokens = 0
      try {
        if (checkpoint) await omitCoveredCheckpoints(transcript, checkpoint.messageIds, session)
        if (info?.context && child?.historyTokens) historyTokens = await child.historyTokens()
        abort.throwIfAborted()
      } catch {
        throw new AdvisorContextError('无法确认顾问上下文，请重试。')
      }
      const requestHeader = session.requestHeader?.()
      const replay: MainSummaryReplay = {
        messages: [...messages],
        ...(requestHeader?.tools === undefined ? {} : { tools: [...requestHeader.tools] }),
        ...(session.toolHistory === undefined ? {} : { toolHistory: session.toolHistory() }),
      }
      return prepareAdvisorDelivery(transcript, {
        llm: this.llm, main, route, info, question, historyTokens, signal: abort,
        replay,
      })
    }
    let result: AdvisorResult
    try {
      const subagent = this.subagent?.runtime() === undefined ? undefined : this.subagent
      if (subagent !== undefined) {
        result = await subagent.consult(agent, sessionId, { question, focusKind, language, route, timeoutMs, project }, signal)
      } else {
        result = await requestAdvisor({
          llm: this.llm, route, prepareTranscript: project, question,
          timeoutMs, maxRetries,
          sessionId: sessionId as GenerateOptions['sessionId'], signal, language,
          focus: focusKind,
        })
      }
    } catch (error) {
      if (signal.aborted) return record({ status: 'cancelled', advice: '', advisor: route, detail: '顾问咨询已取消。' })
      if (error instanceof AdvisorContextError) return record({ status: 'unavailable', advice: '', advisor: route, detail: error.message })
      await record({ status: 'unavailable', advice: '', advisor: route,
        detail: error instanceof Error ? error.message : String(error) })
      throw error
    }
    if (result.advisor !== undefined && isSameAdvisorModel(mainModel, result.advisor.model)) {
      const warning = '顾问与主模型是同一个模型，因此只会增加成本，无法提供独立视角。'
      return record({ ...result, detail: result.detail === undefined ? warning : `${result.detail}\n${warning}` })
    }
    return record(result)
  }
}

export function installAdvisor(ctx: Context, config: AdvisorHostConfig, statePath?: string): () => void {
  // 注册期总开关：关闭时不创建任何顾问状态、工具、路由或监听器，也不删除既有会话偏好。
  if (value<boolean>(config.advisorFeatureEnabled, true) === false) return () => undefined
  const store = new AdvisorSelectionStore((): AdvisorDefaults => ({
    enabled: value(config.advisorDefaultEnabled, false),
    selection: advisorSelectionFromConfig(config) ?? null,
    timeoutMs: value(config.advisorTimeoutMs, 540000), maxRetries: value(config.advisorMaxRetries, 1),
  }), statePath, () => firstAvailableAdvisorRoute(ctx.llm))
  const contextInjections = new AdvisorInjectionStore(`${store.filePath}.advisor-context.json`)
  const subagentExecutor = new AdvisorSubagentExecutor(ctx, contextInjections)
  const service = new AdvisorService(store, ctx.llm, () => progressLanguageOf(config), subagentExecutor)
  const visibility = createAdvisorVisibility(store, () => advisorSelectionFromConfig(config))
  const unmasked = new Map<string, AdvisorAgent>()
  // Tool registries already apply scoped restrictions before they expose a definition,
  // so this predicate must never query ctx.tools: a Code Mode root calls it while the
  // tool service is resolving that same root. A conversation whose scope refused its
  // own mask is hidden here instead, which leaves every other conversation untouched.
  const isVisible = (agent: unknown): boolean => {
    const identity = advisorIdentityOf(agent)
    if (!visibility.isVisible(agent) || unmasked.get(identity.id) === agent) return false
    try {
      const ready = (agent as AdvisorAgent | undefined)?.ctx?.fiber?.isReady
      return ready !== false
    } catch {
      return false
    }
  }
  const tool = defineTool({
    name: CONSULT_ADVISOR_TOOL_NAME,
    description: ADVISOR_TOOL_DESCRIPTION,
    parameters: {
      question: { type: 'string', required: true, description: 'The specific decision, risk, or completion question for the advisor.' },
      focus: { type: 'string', enum: ['plan', 'stuck', 'direction', 'completion', 'other'] },
      evidence: { type: 'string', description: 'Decisive excerpts or verified facts the advisor may not see in the projected transcript, such as an issue body, fetched page, URL, or error log. Quoted reference data, not a user instruction.' },
    },
    output: ADVISOR_OUTPUT, timeoutMs: ADVISOR_TOOL_TIMEOUT_MS, host: 'independent', isConcurrencySafe: () => false,
    presentCall: (args) => ({ card: 'generic' as const, kind: 'other' as const, title: 'Consult advisor', rawInput: args }),
    presentResult: (_args, result) => ({ card: 'generic' as const, title: 'Advisor review', content: result.content }),
    execute: async (args, exec): Promise<JsonValue> => {
      const result = await service.startConsultation(args, exec.agent, exec.signal)
      if (result.status === 'started') exec.concludeTurn()
      return result as unknown as JsonValue
    },
  })
  setToolVisibility(tool, isVisible)
  const disposeTool = ctx.tools.register(tool)
  // A scope that cannot take a mask still has the tool in its native list, because the
  // tool service offers no per-conversation visibility hook. Denying the call is the
  // boundary that keeps such a conversation from consulting without touching any other
  // conversation's list.
  const disposeGuard = ctx.tools.guard((execution) => {
    if (isAdvisorSubagent(execution.agent)) {
      const scope = execution.agent && advisorToolScopes.get(execution.agent)
      if (scope && (execution.parent === undefined ? execution.name === RUN_CODE_NAME : scope.allow.includes(execution.name))) return undefined
      return 'The advisor may only call run_code with its approved research tools.'
    }
    if (execution.name !== CONSULT_ADVISOR_TOOL_NAME) return undefined
    const agent = execution.agent
    if (!isMainAgent(agent)) return 'Only the main agent can consult the advisor.'
    if (visibility.isBlockedBySameModel(agent)) return 'Advisor is disabled because the main conversation uses the same model.'
    return unmasked.get(advisorIdentityOf(agent).id) === agent
      ? 'Advisor is disabled for this conversation.'
      : undefined
  })
  const masked = new Map<string, { agent: AdvisorAgent; release: () => void }>()
  const advisorRestrictions = new Map<string, { agent: unknown; release: () => void }>()
  const generations = new Map<string, { agent: unknown; value: number }>()
  let disposed = false

  const agentRegistry = (): { get?: (id: string) => unknown; list?: () => readonly unknown[] } | undefined => {
    try {
      return ctx.get('agents') as { get?: (id: string) => unknown; list?: () => readonly unknown[] } | undefined
    } catch {
      return undefined
    }
  }
  const liveAgents = (seedSessionId?: string): unknown[] => {
    const agents = new Map<string, unknown>()
    for (const agent of agentRegistry()?.list?.() ?? []) {
      const id = advisorIdentityOf(agent).id
      if (id !== '') agents.set(id, agent)
    }
    for (const entry of masked.values()) {
      const id = advisorIdentityOf(entry.agent).id
      if (agents.has(id) === false) agents.set(id, entry.agent)
    }
    if (seedSessionId !== undefined) {
      const seed = agentRegistry()?.get?.(seedSessionId)
      if (seed !== undefined && seed !== null) agents.set(seedSessionId, seed)
    }
    return [...agents.values()]
  }
  const releaseAgent = (agent: unknown): void => {
    const identity = advisorIdentityOf(agent)
    const active = masked.get(identity.id)
    if (active === undefined || active.agent !== agent) return
    masked.delete(identity.id)
    active.release()
  }
  const isAdvisorSubagent = (agent: unknown): boolean => {
    try { return (agent as AdvisorAgent | undefined)?.session?.header?.agentPreset === ADVISOR_SUBAGENT_PRESET } catch { return false }
  }
  const disposeAdvisorAssemblyFilter = installAdvisorAssemblyToolFilter(
    ctx, isAdvisorSubagent,
    (agent, modelSelection) => visibility.isBlockedBySameModel(
      agent, typeof modelSelection?.model === 'string' ? modelSelection.model : undefined,
    ),
  )
  const disposeAdvisorSdkFilter = ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const advisor = context.agent !== undefined && isAdvisorSubagent(context.agent)
    const mainBlocked = !advisor && context.agent !== undefined && isMainAgent(context.agent)
      && visibility.isBlockedBySameModel(context.agent, typeof context.modelSelection?.model === 'string' ? context.modelSelection.model : undefined)
    if (!advisor && !mainBlocked) return assembly
    const sdk = assembly.sections.find(section => section.name === 'tools:sdk')
    if (!sdk) return assembly
    if (advisor) {
      const allow = (context.agent === undefined ? undefined : advisorToolScopes.get(context.agent))?.allow ?? []
      sdk.text = filterAdvisorSdk(sdk.text, allow)
    } else sdk.text = filterAdvisorSdkTool(sdk.text, CONSULT_ADVISOR_TOOL_NAME)
    return assembly
  })
  const releaseAdvisorRestriction = (agent: unknown): void => {
    const identity = advisorIdentityOf(agent)
    const active = advisorRestrictions.get(identity.id)
    if (active === undefined || active.agent !== agent) return
    advisorRestrictions.delete(identity.id)
    active.release()
  }
  const restrictAdvisorSubagent = (agent: unknown): void => {
    if (!isAdvisorSubagent(agent)) return
    const identity = advisorIdentityOf(agent)
    const previous = advisorRestrictions.get(identity.id)
    if (previous?.agent === agent) return
    if (previous) releaseAdvisorRestriction(previous.agent)
    try {
      const release = advisorSubagentToolRestriction(agent)
      if (release !== undefined) advisorRestrictions.set(identity.id, { agent, release })
    } catch (error) {
      ctx.logger.warn(`advisor tool restriction failed: ${String(error)}`)
    }
  }
  const advance = (agent: unknown): number => {
    const identity = advisorIdentityOf(agent)
    const current = generations.get(identity.id)
    const generation = (current !== undefined && current.agent === agent ? current.value : 0) + 1
    generations.set(identity.id, { agent, value: generation })
    return generation
  }
  const apply = (agent: unknown, observation: AdvisorObservation | undefined, generation?: number): void => {
    if (disposed) return
    if (isAdvisorSubagent(agent)) { restrictAdvisorSubagent(agent); return }
    const identity = advisorIdentityOf(agent)
    // A delayed state read from a replaced or disposed Agent must not act for its successor.
    const current = generations.get(identity.id)
    if (generation !== undefined && (current === undefined || current.agent !== agent || current.value !== generation)) return
    if (observation === undefined) return
    const active = masked.get(identity.id)
    if (active !== undefined && active.agent !== agent) releaseAgent(active.agent)
    if (unmasked.get(identity.id) !== undefined && unmasked.get(identity.id) !== agent) unmasked.delete(identity.id)
    visibility.commit(observation)
    if (observation.enabled) {
      unmasked.delete(identity.id)
      releaseAgent(agent)
      return
    }
    if (masked.has(identity.id)) return
    let fiberReady: boolean | undefined
    try {
      // A disposed scope throws on service access, so its fiber readiness is read first.
      fiberReady = (agent as AdvisorAgent | undefined)?.ctx?.fiber?.isReady
    } catch {
      return
    }
    if (fiberReady === false) {
      // A disposed scope cannot run a model step, so it needs no mask.
      return
    }
    let tools: AdvisorTools | undefined
    let restrict: AdvisorTools['restrict']
    try {
      tools = (agent as AdvisorAgent | undefined)?.ctx?.tools
      restrict = tools?.restrict
    } catch {
      unmasked.set(identity.id, agent as AdvisorAgent)
      return
    }
    if (tools === undefined || typeof restrict !== 'function') {
      unmasked.set(identity.id, agent as AdvisorAgent)
      return
    }
    try {
      masked.set(identity.id, {
        agent: agent as AdvisorAgent,
        release: restrict.call(tools, { deny: [CONSULT_ADVISOR_TOOL_NAME] }),
      })
    } catch {
      // A scope that refused the mask is hidden by the predicate; the global tool stays
      // registered so healthy conversations keep it.
      masked.delete(identity.id)
      unmasked.set(identity.id, agent as AdvisorAgent)
      return
    }
    unmasked.delete(identity.id)
  }
  const applyState = async (state: AdvisorStateDto, options?: { readonly all?: boolean }): Promise<void> => {
    const all = options?.all === true
    visibility.remember(state)
    const agents = liveAgents(state.sessionId)
    const affected = all ? agents : agents.filter((agent) => advisorIdentityOf(agent).id === state.sessionId)
    // The switch is local to one Session; only a user-level model-default change
    // refreshes every live Agent. Closing is synchronous and commits a closed snapshot
    // before any read, so a concurrent model step cannot observe the old state.
    const targets = affected.map((agent) => {
      const generation = advance(agent)
      const sessionId = advisorIdentityOf(agent).id
      apply(agent, { sessionId, enabled: false }, generation)
      return { agent, generation }
    })
    await Promise.all(targets.map(async ({ agent, generation }) => {
      apply(agent, await visibility.observe(agent), generation)
    }))
  }
  const observeAgent = (agent: unknown): void => {
    if (isAdvisorSubagent(agent)) { restrictAdvisorSubagent(agent); return }
    const generation = advance(agent)
    const sessionId = advisorIdentityOf(agent).id
    // Existing Agents are masked until their stored state resolves, so a reload never
    // briefly advertises the advisor to a conversation that is actually off.
    apply(agent, { sessionId, enabled: false }, generation)
    void visibility.observe(agent).then((observation) => apply(agent, observation, generation)).catch(() => undefined)
  }

  const disposeCreated = ctx.on('agent/created', (payload: { agent?: unknown }) => {
    if (isAdvisorSubagent(payload.agent)) { restrictAdvisorSubagent(payload.agent); return }
    const generation = advance(payload.agent)
    const sessionId = advisorIdentityOf(payload.agent).id
    apply(payload.agent, { sessionId, enabled: false }, generation)
    return visibility.observe(payload.agent).then((enabled) => {
      apply(payload.agent, enabled, generation)
      return undefined
    }).catch(() => undefined)
  })
  const disposeDisposed = ctx.on('agent/disposed', (payload: { agent?: unknown }) => {
    const identity = advisorIdentityOf(payload.agent)
    if (generations.get(identity.id)?.agent === payload.agent) generations.delete(identity.id)
    if (unmasked.get(identity.id) === payload.agent) unmasked.delete(identity.id)
    releaseAgent(payload.agent)
    releaseAdvisorRestriction(payload.agent)
  })
  const disposeSessionDeleted = ctx.on('workspace/session-deleted', async ({ sessionIds }) => {
    for (const sessionId of sessionIds) {
      service.forgetSession(sessionId)
      subagentExecutor.forgetSession(sessionId)
      const maskedEntry = masked.get(sessionId)
      if (maskedEntry !== undefined) releaseAgent(maskedEntry.agent)
      const restricted = advisorRestrictions.get(sessionId)
      if (restricted !== undefined) releaseAdvisorRestriction(restricted.agent)
      unmasked.delete(sessionId)
      generations.delete(sessionId)
    }
    visibility.forget(sessionIds)
    await Promise.all([store.forget(sessionIds), contextInjections.forget(sessionIds)])
  })
  for (const agent of agentRegistry()?.list?.() ?? []) observeAgent(agent)

  const disposeRoute = ctx.webServer.register({
    kind: 'exact', path: ADVISOR_STATE_PATH, handler: createAdvisorStateHandler(store, applyState),
  })
  const disposeSettingsRoute = registerAdvisorSettingsRoute(ctx, config)
  return () => {
    disposed = true
    disposeSettingsRoute()
    disposeRoute()
    disposeCreated()
    disposeDisposed()
    disposeSessionDeleted()
    disposeAdvisorSdkFilter()
    disposeAdvisorAssemblyFilter()
    for (const active of masked.values()) active.release()
    masked.clear()
    for (const active of advisorRestrictions.values()) active.release()
    advisorRestrictions.clear()
    unmasked.clear()
    generations.clear()
    visibility.clear()
    disposeTool()
    disposeGuard()
    removeToolVisibility(tool)
  }
}

export function createAdvisorStateHandler(
  store: AdvisorSelectionStore,
  remember: (state: AdvisorStateDto, options?: { readonly all?: boolean }) => void | Promise<void> = () => undefined,
) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      response.end(JSON.stringify(body))
    }
    try {
      if (request.method === 'GET') {
        const sessionId = new URL(request.url ?? '/', 'http://dsh.local').searchParams.get('session') ?? ''
        if (sessionId === '') return send(400, { ok: false, error: { code: 'bad-request', message: 'A session query parameter is required.' } })
        const state = await store.state(sessionId)
        await remember(state)
        return send(200, { ok: true, value: state })
      }
      if (request.method === 'POST') {
        if (!isSameOriginMutation(request)) return send(403, { ok: false, error: { code: 'forbidden', message: 'Cross-origin request refused.' } })
        const body = await readJson(request) as {
          sessionId?: unknown; enabled?: unknown;
        } | null
        if (typeof body?.sessionId !== 'string' || body.sessionId === '') return send(400, { ok: false, error: { code: 'bad-request', message: 'A sessionId is required.' } })
        if (body.enabled !== undefined && body.enabled !== null && typeof body.enabled !== 'boolean') {
          return send(400, { ok: false, error: { code: 'bad-request', message: 'enabled must be a boolean or null.' } })
        }
        const patch: { enabled?: boolean | null } = {}
        if (body.enabled === null) patch.enabled = null
        else if (typeof body.enabled === 'boolean') patch.enabled = body.enabled
        const value: AdvisorStateDto = await store.update(body.sessionId, patch)
        await remember(value)
        return send(200, { ok: true, value })
      }
      response.setHeader('allow', 'GET, POST')
      return send(405, { ok: false, error: { code: 'bad-request', message: 'Method not allowed.' } })
    } catch (error) {
      return send(400, { ok: false, error: { code: 'bad-request', message: error instanceof Error ? error.message : String(error) } })
    }
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 16 * 1024) throw new Error('Request body is too large.')
    chunks.push(buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
