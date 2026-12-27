import { MEMORY_MAINTENANCE_PATH, type MemoryMaintenanceAnswerDto, type MemoryMaintenanceQuestionDto } from '../../shared/memory-maintenance.ts'

export interface MemoryMaintenanceResponseLike {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

export type MemoryMaintenanceFetch = (url: string, init?: RequestInit) => Promise<MemoryMaintenanceResponseLike>

export interface MemoryMaintenanceApiOptions {
  readonly fetch?: MemoryMaintenanceFetch
}

export interface MemoryMaintenanceListState {
  readonly questions: readonly MemoryMaintenanceQuestionDto[]
  readonly maintaining: boolean
  readonly subprojectMaintaining: boolean
}

export interface MemoryMaintenanceApi {
  list(signal?: AbortSignal): Promise<readonly MemoryMaintenanceQuestionDto[]>
  readState?(signal?: AbortSignal): Promise<MemoryMaintenanceListState>
  answer(answer: MemoryMaintenanceAnswerDto, signal?: AbortSignal): Promise<void>
}

export class MemoryMaintenanceRequestError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'MemoryMaintenanceRequestError'
    this.status = status
  }
}

export interface MemoryDirectoryQuestion extends MemoryMaintenanceQuestionDto {
  readonly directoryName: string
}

export function isDirectoryQuestion(question: MemoryMaintenanceQuestionDto): question is MemoryDirectoryQuestion {
  return question.directoryName !== undefined && question.options.some(option => option.value === 'register')
    && question.options.some(option => option.value === 'keep')
    && question.options.every(option => ['register', 'keep', 'defer'].includes(option.value))
}

export interface MemoryMaintenanceProjectGroup {
  readonly projectKey: string
  readonly projectName: string
  readonly questions: readonly MemoryMaintenanceQuestionDto[]
}

export interface MemoryMaintenanceSnapshot {
  readonly questions: readonly MemoryMaintenanceQuestionDto[]
  readonly maintaining: boolean
  readonly subprojectMaintaining: boolean
  readonly loaded: boolean
  readonly loading: boolean
  readonly loadError: string | null
  readonly pendingIds: readonly string[]
  readonly errors: Readonly<Record<string, string>>
  readonly deferredIds: readonly string[]
}

export interface MemoryMaintenanceController {
  getSnapshot(): MemoryMaintenanceSnapshot
  subscribe(listener: () => void): () => void
  refresh(): Promise<void>
  answer(question: MemoryMaintenanceQuestionDto | string, choice: string): Promise<boolean>
  submitAnswer(question: MemoryMaintenanceQuestionDto | string, choice: string): Promise<boolean>
  submitDirectories(projectKey: string, selected: ReadonlyMap<string, number>, choice: 'register' | 'keep' | 'defer'): Promise<void>
  defer(questionId: string): void
  restore(questionId: string): void
  start(): () => void
  dispose(): void
}

export interface MemoryMaintenanceControllerOptions {
  readonly api?: MemoryMaintenanceApi
  readonly initialQuestions?: readonly MemoryMaintenanceQuestionDto[]
}

export const MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS = 60_000

export interface MemoryMaintenanceVisibilityDocument {
  readonly visibilityState: DocumentVisibilityState
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

// 只在页面可见时轮询，回到前台立即补一次；卸载时同时清掉计时器和监听器
export function startMemoryMaintenanceVisibleRefresh(
  controller: Pick<MemoryMaintenanceController, 'refresh'>,
  visibilityDocument: MemoryMaintenanceVisibilityDocument | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
  if (visibilityDocument === undefined) return () => {}
  let timer: ReturnType<typeof setInterval> | undefined
  const stopTimer = (): void => {
    if (timer === undefined) return
    clearInterval(timer)
    timer = undefined
  }
  const startTimer = (): void => {
    if (timer !== undefined) return
    timer = setInterval(() => { void controller.refresh() }, MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS)
  }
  const handleVisibilityChange = (): void => {
    if (visibilityDocument.visibilityState === 'visible') {
      startTimer()
      void controller.refresh()
      return
    }
    stopTimer()
  }
  visibilityDocument.addEventListener('visibilitychange', handleVisibilityChange)
  if (visibilityDocument.visibilityState === 'visible') startTimer()
  return () => {
    stopTimer()
    visibilityDocument.removeEventListener('visibilitychange', handleVisibilityChange)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isQuestionOption(value: unknown): boolean {
  if (!isRecord(value)) return false
  return typeof value.label === 'string' && value.label.trim() !== '' && typeof value.value === 'string' && value.value.trim() !== ''
}

export function isMemoryMaintenanceQuestionDto(value: unknown): value is MemoryMaintenanceQuestionDto {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' && value.id !== ''
    && typeof value.taskId === 'string' && value.taskId !== ''
    && typeof value.projectKey === 'string' && value.projectKey !== ''
    && typeof value.projectName === 'string' && value.projectName !== ''
    && (value.directoryName === undefined || (typeof value.directoryName === 'string' && value.directoryName.trim() !== ''))
    && typeof value.prompt === 'string' && value.prompt !== ''
    && (value.detail === null || value.detail === undefined || typeof value.detail === 'string')
    && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 1
    && Array.isArray(value.options) && value.options.every(isQuestionOption)
}

export function parseMemoryMaintenanceStateResponse(value: unknown): MemoryMaintenanceListState {
  const questions = parseMemoryMaintenanceQuestionsResponse(value)
  return { questions, maintaining: isRecord(value) && value.maintaining === true, subprojectMaintaining: isRecord(value) && value.subprojectMaintaining === true }
}

export function parseMemoryMaintenanceQuestionsResponse(value: unknown): readonly MemoryMaintenanceQuestionDto[] {
  if (!isRecord(value) || !Array.isArray(value.questions)) throw new Error('记忆维护问题响应格式无效。')
  const seen = new Set<string>()
  const questions: MemoryMaintenanceQuestionDto[] = []
  for (const item of value.questions) {
    if (!isMemoryMaintenanceQuestionDto(item)) throw new Error('记忆维护问题响应格式无效。')
    if (seen.has(item.id)) continue
    seen.add(item.id)
    questions.push({
      id: item.id, taskId: item.taskId, projectKey: item.projectKey, projectName: item.projectName,
      ...(item.directoryName !== undefined && { directoryName: item.directoryName }),
      prompt: item.prompt, detail: item.detail ?? null, revision: item.revision,
      options: item.options.map(option => ({ label: option.label, value: option.value })),
    })
  }
  return questions
}

export function groupMemoryMaintenanceQuestions(
  questions: readonly MemoryMaintenanceQuestionDto[],
): readonly MemoryMaintenanceProjectGroup[] {
  const groupMap = new Map<string, MemoryMaintenanceProjectGroup & { questions: MemoryMaintenanceQuestionDto[] }>()
  for (const question of questions) {
    const existing = groupMap.get(question.projectKey)
    if (existing !== undefined) { existing.questions.push(question); continue }
    groupMap.set(question.projectKey, {
      projectKey: question.projectKey, projectName: question.projectName, questions: [question],
    })
  }
  return [...groupMap.values()]
}

export const memoryMaintenanceQuestionGroups = groupMemoryMaintenanceQuestions

export function memoryMaintenanceErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message.trim()
  return typeof error === 'string' && error.trim() !== '' ? error.trim() : '请求失败'
}

async function responseError(response: MemoryMaintenanceResponseLike): Promise<MemoryMaintenanceRequestError> {
  try {
    const body = await response.json()
    if (isRecord(body) && typeof body.error === 'string' && body.error.trim() !== '') {
      return new MemoryMaintenanceRequestError(body.error.trim(), response.status)
    }
  } catch { /* 响应没有 JSON 错误正文时使用状态码 */ }
  return new MemoryMaintenanceRequestError(`请求失败（HTTP ${response.status}）`, response.status)
}

export function createMemoryMaintenanceApi(options: MemoryMaintenanceApiOptions = {}): MemoryMaintenanceApi {
  const request = options.fetch ?? ((url: string, init?: RequestInit) => globalThis.fetch(url, init))
  const readState = async (signal?: AbortSignal): Promise<MemoryMaintenanceListState> => {
    const response = await request(MEMORY_MAINTENANCE_PATH, {
      method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) throw await responseError(response)
    return parseMemoryMaintenanceStateResponse(await response.json())
  }
  return {
    list: async signal => (await readState(signal)).questions,
    readState,
    answer: async (answer, signal) => {
      const response = await request(MEMORY_MAINTENANCE_PATH, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ id: answer.id, revision: answer.revision, choice: answer.choice }),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok) throw await responseError(response)
      let body: unknown
      try { body = await response.json() } catch { throw new MemoryMaintenanceRequestError('记忆维护回复响应格式无效。', response.status) }
      if (!isRecord(body) || body.ok !== true) throw new MemoryMaintenanceRequestError('记忆维护回复响应格式无效。', response.status)
    },
  }
}

export function createMemoryMaintenanceController(options: MemoryMaintenanceControllerOptions = {}): MemoryMaintenanceController {
  const api = options.api ?? createMemoryMaintenanceApi()
  const listenerSet = new Set<() => void>()
  let snapshot: MemoryMaintenanceSnapshot = {
    questions: [...(options.initialQuestions ?? [])], maintaining: false, subprojectMaintaining: false, loaded: options.initialQuestions !== undefined, loading: false,
    loadError: null, pendingIds: [], errors: {}, deferredIds: [],
  }
  let refreshPromise: Promise<void> | undefined
  let refreshAbort: AbortController | undefined
  const answerAborts = new Map<string, AbortController>()
  let activeCount = 0
  let stateVersion = 0

  const update = (patch: Partial<MemoryMaintenanceSnapshot>): void => {
    snapshot = { ...snapshot, ...patch }
    for (const listener of listenerSet) listener()
  }

  const refresh = (): Promise<void> => {
    if (refreshPromise !== undefined) return refreshPromise
    const abort = new AbortController()
    refreshAbort = abort
    const requestVersion = stateVersion
    update({ loading: true, loadError: null })
    const request = (async () => {
      try {
        const state = api.readState === undefined
          ? { questions: await api.list(abort.signal), maintaining: false, subprojectMaintaining: false }
          : await api.readState(abort.signal)
        if (abort.signal.aborted || requestVersion !== stateVersion) return
        const questions = state.questions
        const questionIds = new Set(questions.map(question => question.id))
        const errors: Record<string, string> = {}
        for (const [id, message] of Object.entries(snapshot.errors)) if (questionIds.has(id)) errors[id] = message
        update({
          questions, maintaining: state.maintaining, subprojectMaintaining: state.subprojectMaintaining, loaded: true, loading: false, loadError: null, errors,
          deferredIds: snapshot.deferredIds.filter(id => questionIds.has(id)),
        })
      } catch (error) {
        if (abort.signal.aborted || requestVersion !== stateVersion) return
        update({ loading: false, loadError: memoryMaintenanceErrorMessage(error) })
      } finally {
        if (refreshAbort === abort) refreshAbort = undefined
        if (requestVersion !== stateVersion && snapshot.loading) update({ loading: false })
      }
    })()
    refreshPromise = request
    void request.finally(() => { if (refreshPromise === request) refreshPromise = undefined })
    return request
  }

  const answer = async (questionOrId: MemoryMaintenanceQuestionDto | string, choice: string): Promise<boolean> => {
    const id = typeof questionOrId === 'string' ? questionOrId : questionOrId.id
    if (snapshot.pendingIds.includes(id)) return false
    const question = snapshot.questions.find(item => item.id === id)
    if (question === undefined) return false
    if (typeof questionOrId !== 'string' && question.revision !== questionOrId.revision) {
      void refresh()
      return false
    }
    if (!question.options.some(option => option.value === choice)) return false
    const abort = new AbortController()
    answerAborts.set(id, abort)
    const errors = { ...snapshot.errors }
    delete errors[id]
    update({ pendingIds: [...snapshot.pendingIds, id], errors })
    try {
      await api.answer({ id: question.id, revision: question.revision, choice }, abort.signal)
      if (abort.signal.aborted) return false
      stateVersion += 1
      const remainingErrors = { ...snapshot.errors }
      delete remainingErrors[id]
      update({
        questions: snapshot.questions.filter(item => item.id !== id),
        pendingIds: snapshot.pendingIds.filter(item => item !== id), errors: remainingErrors,
        deferredIds: snapshot.deferredIds.filter(item => item !== id), loading: false,
      })
      return true
    } catch (error) {
      if (abort.signal.aborted) return false
      update({ pendingIds: snapshot.pendingIds.filter(item => item !== id), errors: { ...snapshot.errors, [id]: memoryMaintenanceErrorMessage(error) } })
      if (error instanceof MemoryMaintenanceRequestError && (error.status === 404 || error.status === 409)) await refresh()
      return false
    } finally {
      if (answerAborts.get(id) === abort) answerAborts.delete(id)
    }
  }

  const submitDirectories: MemoryMaintenanceController['submitDirectories'] = async (projectKey, selected, choice) => {
    const questions = snapshot.questions.filter(question => question.projectKey === projectKey && isDirectoryQuestion(question)
      && selected.get(question.id) === question.revision && !snapshot.deferredIds.includes(question.id))
    if (!questions.length || questions.some(question => snapshot.pendingIds.includes(question.id))) return
    if (choice === 'defer') {
      update({ deferredIds: [...snapshot.deferredIds, ...questions.map(question => question.id)] })
      return
    }
    await Promise.all(questions.map(question => answer(question, choice)))
  }

  const defer = (questionId: string): void => {
    if (snapshot.pendingIds.includes(questionId) || !snapshot.questions.some(question => question.id === questionId)) return
    if (snapshot.deferredIds.includes(questionId)) return
    update({ deferredIds: [...snapshot.deferredIds, questionId] })
  }

  const restore = (questionId: string): void => {
    if (!snapshot.deferredIds.includes(questionId)) return
    update({ deferredIds: snapshot.deferredIds.filter(id => id !== questionId) })
  }

  const stopRequests = (): void => {
    stateVersion += 1
    refreshAbort?.abort()
    for (const abort of answerAborts.values()) abort.abort()
    answerAborts.clear()
    refreshPromise = undefined
    if (snapshot.loading || snapshot.pendingIds.length > 0) update({ loading: false, pendingIds: [] })
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: listener => { listenerSet.add(listener); return () => { listenerSet.delete(listener) } },
    refresh,
    answer,
    submitAnswer: answer,
    submitDirectories,
    defer,
    restore,
    start: () => {
      activeCount += 1
      if (activeCount === 1) void refresh()
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        activeCount -= 1
        if (activeCount === 0) stopRequests()
      }
    },
    dispose: stopRequests,
  }
}
