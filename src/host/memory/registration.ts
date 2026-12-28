import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  MEMORY_PROJECT_REGISTRATION_QUESTION_ID,
  MEMORY_PROJECT_REGISTRATION_TIMEOUT_MS,
  MEMORY_REGISTER_PROJECTS_TOOL_NAME,
  type MemoryProjectRegistrationResult,
} from '../../shared/memory-registration.ts'
import { isMemoryReminderAgent } from './memory-reminder.ts'
import { includeMemoryModeTools } from './mode.ts'
import type { MemoryProjectRegistrationSnapshot, MemoryService } from './service.ts'

interface MemoryRegistrationAgentLike {
  id?: unknown
  session?: { id?: unknown }
}

interface UserQuestionOptionLike {
  readonly label: string
  readonly description?: string
}

interface UserQuestionItemLike {
  readonly id: string
  readonly question: string
  readonly detail?: string
  readonly header?: string
  readonly options?: readonly UserQuestionOptionLike[]
  readonly multiSelect?: boolean
}

interface UserQuestionAnswerItemLike {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

interface UserQuestionsServiceLike {
  ask(request: {
    agent?: unknown
    questions: readonly UserQuestionItemLike[]
    signal?: AbortSignal
    timeoutMs: number
  }): Promise<{ readonly answers: readonly UserQuestionAnswerItemLike[] }>
}

interface RegistrationAnswerSelection {
  readonly kind: 'selected' | 'rejected' | 'invalid'
  readonly projects: readonly string[]
}

function registrationResult(
  status: MemoryProjectRegistrationResult['status'],
  message: string,
  registeredProjects: readonly string[] = [],
): MemoryProjectRegistrationResult {
  return { status, message, registeredProjects }
}

function toJsonValue(result: MemoryProjectRegistrationResult): JsonValue {
  return result as unknown as JsonValue
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) return ''
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : ''
}

function readRequestedProjects(args: unknown): string[] {
  if (typeof args !== 'object' || args === null) throw new Error('projects 必须是非空字符串数组。')
  const projects = (args as { projects?: unknown }).projects
  if (!Array.isArray(projects) || projects.length === 0) throw new Error('projects 必须是非空字符串数组。')
  if (!projects.every(project => typeof project === 'string' && project.trim() !== '')) {
    throw new Error('projects 中的每一项都必须是非空字符串。')
  }
  return [...new Set(projects.map(project => project.trim()))]
}

function readAskUser(args: unknown): boolean {
  const value = (args as { askUser?: unknown }).askUser
  if (value === undefined) return true
  if (typeof value !== 'boolean') throw new Error('askUser 必须是布尔值。')
  return value
}

function agentSessionId(agent: unknown): string | null {
  const candidate = agent as MemoryRegistrationAgentLike | undefined
  const value = candidate?.session?.id ?? candidate?.id
  return typeof value === 'string' && value !== '' ? value : null
}

function buildRegistrationQuestion(snapshot: MemoryProjectRegistrationSnapshot): UserQuestionItemLike {
  return {
    id: MEMORY_PROJECT_REGISTRATION_QUESTION_ID,
    header: snapshot.rootPath,
    question: '要为哪些子目录单独保存记忆？',
    detail: '确认后会在所选目录和尚未登记的项目根创建 .dsh/memory-id。父项目可以读写子项目记忆，反向则不允许。',
    options: snapshot.projects.map(project => ({ label: project })),
    multiSelect: true,
  }
}

function selectionFromAnswer(answer: { readonly answers: readonly UserQuestionAnswerItemLike[] }, snapshot: MemoryProjectRegistrationSnapshot): RegistrationAnswerSelection {
  const item = answer.answers.find(candidate => candidate.id === MEMORY_PROJECT_REGISTRATION_QUESTION_ID)
  if (item === undefined || !Array.isArray(item.selected)) return { kind: 'invalid', projects: [] }
  if (typeof item.custom === 'string' && item.custom.trim() !== '') return { kind: 'invalid', projects: [] }
  const allowed = new Set(snapshot.projects)
  const selected = new Set<string>()
  for (const label of item.selected) {
    if (typeof label !== 'string' || !allowed.has(label)) return { kind: 'invalid', projects: [] }
    selected.add(label)
  }
  if (selected.size === 0) return { kind: 'rejected', projects: [] }
  return { kind: 'selected', projects: snapshot.projects.filter(project => selected.has(project)) }
}

function askFailureResult(error: unknown, lifetimeSignal: AbortSignal, execSignal: AbortSignal | undefined): MemoryProjectRegistrationResult {
  const code = errorCode(error)
  if (code === 'ASK_TIMED_OUT') return registrationResult('timeout', '等待确认超时，未登记子项目。')
  if (lifetimeSignal.aborted) return registrationResult('cancelled', '插件已卸载，登记已取消。')
  if (code === 'NO_PROVIDER' || code === 'DELEGATED_CALLER' || code === 'CALLER_NOT_LIVE') {
    return registrationResult('unavailable', '当前无法请求用户确认，未登记子项目。')
  }
  if (code === 'ASK_CANCELLED' || code === 'ASK_ABORTED' || execSignal?.aborted === true) {
    return registrationResult('cancelled', '已取消登记。')
  }
  return registrationResult('cancelled', `未能登记子项目：${errorMessage(error)}`)
}

const REGISTRATION_OUTPUT = {
  schema: { type: 'json' } as const,
  render: (_args: unknown, value: JsonValue): ContentBlock[] => [{ type: 'text', text: JSON.stringify(value) }],
}

export function registerMemoryProjectRegistration(
  ctx: Context,
  service: MemoryService,
): () => void {
  const lifetime = new AbortController()
  const activeSessions = new Set<string>()
  const tool = defineTool({
    name: MEMORY_REGISTER_PROJECTS_TOOL_NAME,
    description: 'Register independent projects below the current project so each keeps its own memory. Decide whether the user should confirm the directory scope with askUser: set true when the user did not explicitly choose these directories or their scope is uncertain, and set false when the user explicitly asked to register these exact directories. Batch related directories. Only use paths returned in registeredProjects. A declined request is not permission to retry.',
    parameters: {
      projects: { type: 'array', items: { type: 'string' }, required: true, description: 'Existing subdirectories relative to the project root, e.g. ["apps/web", "packages/api"]. No absolute paths or parent traversal.' },
      askUser: { type: 'boolean', description: 'Whether to ask the user to confirm the directory scope in the notification-bell multi-select prompt. Set true when the scope is not explicitly confirmed, false to register the listed directories directly.' },
    },
    output: REGISTRATION_OUTPUT,
    execute: async (args, exec) => {
      const requested = readRequestedProjects(args)
      const askUser = readAskUser(args)
      if (!isMemoryReminderAgent(exec.agent)) {
        return toJsonValue(registrationResult('rejected', '只有主会话可以登记子项目。'))
      }
      const sessionId = agentSessionId(exec.agent)
      if (sessionId === null) throw new Error('无法确认当前会话，不能登记子项目。')
      if (activeSessions.has(sessionId)) {
        return toJsonValue(registrationResult('rejected', '该会话已有一项登记申请，请等待用户确认。'))
      }
      activeSessions.add(sessionId)
      try {
        const snapshot = await service.snapshotProjectRegistration(exec.agent, requested)
        if (lifetime.signal.aborted || exec.signal?.aborted) {
          return toJsonValue(registrationResult('cancelled', '登记已取消，请重新检查项目列表。'))
        }
        if (!askUser) {
          try {
            const registered = await service.registerProjects(exec.agent, snapshot.projects, snapshot)
            return toJsonValue(registrationResult('registered', `已登记子项目：${registered.join('、')}。`, registered))
          } catch (error) {
            return toJsonValue(registrationResult('stale', `未能登记子项目：${errorMessage(error)}`))
          }
        }
        const userQuestions = ctx.get('userQuestions') as UserQuestionsServiceLike | undefined
        if (userQuestions === undefined || typeof userQuestions.ask !== 'function') {
          return toJsonValue(registrationResult('unavailable', '当前无法请求用户确认，未登记子项目。'))
        }
        const signal = exec.signal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, exec.signal])
        let answer: { readonly answers: readonly UserQuestionAnswerItemLike[] }
        try {
          answer = await userQuestions.ask({
            agent: exec.agent, questions: [buildRegistrationQuestion(snapshot)], signal,
            timeoutMs: MEMORY_PROJECT_REGISTRATION_TIMEOUT_MS,
          })
        } catch (error) {
          return toJsonValue(askFailureResult(error, lifetime.signal, exec.signal))
        }
        if (signal.aborted) {
          return toJsonValue(registrationResult('cancelled', '登记已取消，未创建项目标记。'))
        }
        const selection = selectionFromAnswer(answer, snapshot)
        if (selection.kind === 'invalid') return toJsonValue(registrationResult('rejected', '选择与申请不符，未登记子项目。'))
        if (selection.kind === 'rejected') return toJsonValue(registrationResult('rejected', '未选择任何项目目录，未登记。'))
        try {
          // registerProjects 要求 expected.projects 与本次提交完全一致；从原始快照派生用户选中的子集快照，仍复核同一会话、根和目录身份
          const selectedSnapshot: MemoryProjectRegistrationSnapshot = {
            ...snapshot,
            projects: selection.projects,
            targets: snapshot.targets.filter(target => selection.projects.includes(target.project)),
          }
          const registered = await service.registerProjects(exec.agent, selection.projects, selectedSnapshot)
          return toJsonValue(registrationResult('registered', `已登记子项目：${registered.join('、')}。`, registered))
        } catch (error) {
          return toJsonValue(registrationResult('stale', `无法完成登记：${errorMessage(error)}`))
        }
      } finally {
        activeSessions.delete(sessionId)
      }
    },
  })
  const dispose = includeMemoryModeTools(ctx, [tool])
  return () => {
    lifetime.abort()
    dispose()
  }
}
