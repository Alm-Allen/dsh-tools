import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { isSameOriginMutation } from '../same-origin.ts'
import { readRequestJsonObject, sendJson } from '../route-http.ts'
import {
  MEMORY_MAINTENANCE_PATH,
  type MemoryMaintenanceErrorDto,
  type MemoryMaintenanceQuestionDto,
  type MemoryMaintenanceQuestionOptionDto,
  type MemoryMaintenanceQuestionsDto,
} from '../../shared/memory-maintenance.ts'
import {
  MemoryMaintenanceConflictError,
  MemoryMaintenanceNotFoundError,
  MemoryMaintenanceStateError,
  MemoryMaintenanceStoreError,
  type MemoryMaintenanceJson,
  type MemoryMaintenanceQuestion,
  type MemoryMaintenanceStore,
} from './maintenance-store.ts'
import { MEMORY_MAINTENANCE_DISCOVERY_KIND, discoveryPayloadOf } from './discovery.ts'
import { MemoryProjectRootError, normalizeProjectPath } from './project-root.ts'
import type { MemoryService } from './service.ts'

export interface RegisterMemoryMaintenanceRouteOptions {
  readonly service: MemoryService
  readonly store: () => MemoryMaintenanceStore | undefined
  readonly onAnswered?: (taskId: string) => void
  readonly maintaining?: () => boolean
  readonly subprojectMaintaining?: () => boolean
}

export interface MemoryMaintenanceAnswerOutcome {
  readonly taskId: string
  readonly changed: boolean
}

function optionsOf(value: MemoryMaintenanceJson): MemoryMaintenanceQuestionOptionDto[] {
  if (!Array.isArray(value)) return []
  const options: MemoryMaintenanceQuestionOptionDto[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const label = (item as Record<string, unknown>).label
    const optionValue = (item as Record<string, unknown>).value
    if (typeof label === 'string' && typeof optionValue === 'string' && optionValue !== '') options.push({ label, value: optionValue })
  }
  return options
}

export async function listMemoryMaintenanceQuestions(
  service: Pick<MemoryService, 'projectIdentity' | 'maintenanceDirectChildren'>, store: MemoryMaintenanceStore,
): Promise<MemoryMaintenanceQuestionDto[]> {
  const names = new Map<string, string>()
  const registeredNamesByProject = new Map<string, Set<string>>()
  const shownCandidateIds = new Set<string>()
  const questions: MemoryMaintenanceQuestionDto[] = []
  let after: MemoryMaintenanceQuestion | undefined
  while (questions.length < 500) {
    const page = store.listQuestions({ state: 'open', limit: 500, ...(after && { after }) })
    for (const question of page) {
      const task = store.get(question.taskId)
      if (task?.state !== 'waiting_user' || task.projectKey !== question.projectKey) continue
      const { projectKey } = question
      let directoryName: string | undefined
      if (task.kind === MEMORY_MAINTENANCE_DISCOVERY_KIND) {
        const payload = discoveryPayloadOf(task.payload)
        if (!payload || shownCandidateIds.has(payload.candidateId)) continue
        let registeredNames = registeredNamesByProject.get(projectKey)
        if (!registeredNames) {
          try {
            const children = await service.maintenanceDirectChildren(projectKey)
            registeredNames = new Set(children.map(child => normalizeProjectPath(child.name)))
          } catch (error) {
            if (!(error instanceof MemoryProjectRootError)) throw error
            // 目录暂时不可用时保留问题，不阻塞其他项目
            registeredNames = new Set()
          }
          registeredNamesByProject.set(projectKey, registeredNames)
        }
        if (registeredNames.has(normalizeProjectPath(payload.name))) continue
        const candidate = store.getDiscoveryCandidate(payload.candidateId)
        if (!candidate || candidate.projectKey !== projectKey || candidate.name !== payload.name || candidate.fingerprint !== payload.fingerprint) continue
        if (candidate.decision !== 'independent' && candidate.decision !== 'uncertain') continue
        shownCandidateIds.add(candidate.id)
        directoryName = candidate.name
      }
      let projectName = names.get(projectKey)
      if (projectName === undefined) {
        const rootPath = service.projectIdentity(projectKey)?.rootPath ?? ''
        projectName = rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? projectKey.slice(0, 8)
        names.set(projectKey, projectName)
      }
      questions.push({
        id: question.id, taskId: question.taskId, projectKey, projectName,
        ...(directoryName !== undefined && { directoryName }),
        prompt: question.prompt, detail: question.detail, revision: question.revision, options: optionsOf(question.options),
      })
      if (questions.length === 500) break
    }
    if (page.length < 500) break
    after = page.at(-1)
  }
  return questions
}

export function answerMemoryMaintenanceQuestion(store: MemoryMaintenanceStore, body: Record<string, unknown>): MemoryMaintenanceAnswerOutcome {
  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (id === '') throw new MemoryMaintenanceRequestError(400, '缺少问题 id。')
  if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 1) throw new MemoryMaintenanceRequestError(400, '缺少有效的问题版本。')
  const choice = typeof body.choice === 'string' ? body.choice.trim() : ''
  if (choice === '') throw new MemoryMaintenanceRequestError(400, '缺少回答选项。')
  const question = store.getQuestion(id)
  if (question === undefined) throw new MemoryMaintenanceRequestError(404, '维护问题不存在或已处理。')
  const allowed = optionsOf(question.options)
  if (!allowed.some(option => option.value === choice)) throw new MemoryMaintenanceRequestError(400, '回答选项无效。')
  if (choice === 'defer') throw new MemoryMaintenanceRequestError(400, '暂缓处理不是回答，请直接关闭通知。')
  try {
    const wasOpen = question.state === 'open'
    const answered = store.answerQuestion(id, body.revision, { choice })
    return { taskId: answered.task.id, changed: wasOpen }
  } catch (error) {
    if (error instanceof MemoryMaintenanceNotFoundError) throw new MemoryMaintenanceRequestError(404, '维护问题不存在或已处理。')
    if (error instanceof MemoryMaintenanceConflictError || error instanceof MemoryMaintenanceStateError) throw new MemoryMaintenanceRequestError(409, '维护问题已变化，请刷新后重试。')
    if (error instanceof MemoryMaintenanceStoreError) throw new MemoryMaintenanceRequestError(400, '维护问题无法回答。')
    throw error
  }
}

export class MemoryMaintenanceRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'MemoryMaintenanceRequestError' }
}

function errorBody(error: string): MemoryMaintenanceErrorDto { return { error } }

export function registerMemoryMaintenanceRoute(ctx: Context, options: RegisterMemoryMaintenanceRouteOptions): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== MEMORY_MAINTENANCE_PATH) { sendJson(response, 404, errorBody('Not Found')); return }
    if (request.method === 'GET') {
      try {
        const store = options.store()
        const questions: MemoryMaintenanceQuestionsDto = {
          questions: store === undefined ? [] : await listMemoryMaintenanceQuestions(options.service, store),
          ...(options.maintaining?.() === true ? { maintaining: true } : {}),
          ...(options.subprojectMaintaining?.() === true ? { subprojectMaintaining: true } : {}),
        }
        sendJson(response, 200, questions)
      } catch {
        sendJson(response, 500, errorBody('无法读取维护问题。'))
      }
      return
    }
    if (request.method !== 'POST') { sendJson(response, 405, errorBody('Method Not Allowed')); return }
    if (!isSameOriginMutation(request)) { sendJson(response, 403, errorBody('Cross-origin request rejected.')); return }
    let body: Record<string, unknown>
    try { body = await readRequestJsonObject(request) } catch { sendJson(response, 400, errorBody('Malformed JSON request.')); return }
    try {
      const store = options.store()
      if (store === undefined) { sendJson(response, 404, errorBody('维护问题不存在或已处理。')); return }
      const outcome = answerMemoryMaintenanceQuestion(store, body)
      sendJson(response, 200, { ok: true })
      if (outcome.changed) {
        try { options.onAnswered?.(outcome.taskId) } catch { /* 回答已经保存，唤醒失败不能改变响应 */ }
      }
    } catch (error) {
      if (error instanceof MemoryMaintenanceRequestError) { sendJson(response, error.status, errorBody(error.message)); return }
      sendJson(response, 500, errorBody('维护问题暂时无法保存，请稍后重试。'))
    }
  }
  return ctx.webServer.register({ kind: 'exact', path: MEMORY_MAINTENANCE_PATH, handler })
}
