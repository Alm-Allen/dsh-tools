import { describe, expect, it, vi } from 'vitest'
import { MEMORY_MAINTENANCE_PATH, type MemoryMaintenanceQuestionDto } from '../src/shared/memory-maintenance.ts'
import { en, zh } from '../src/client/notifications/locales.ts'
import {
  MemoryMaintenanceRequestError, createMemoryMaintenanceApi, createMemoryMaintenanceController, groupMemoryMaintenanceQuestions,
  MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS, parseMemoryMaintenanceQuestionsResponse, parseMemoryMaintenanceStateResponse, startMemoryMaintenanceVisibleRefresh,
} from '../src/client/notifications/memory-maintenance-notifications.ts'

function question(id: string, projectKey = 'p1', projectName = '项目一', revision = 1): MemoryMaintenanceQuestionDto {
  return {
    id, taskId: 'task-' + id, projectKey, projectName, prompt: '要把这个目录单独保存吗？', detail: '这个目录有独立的项目资料。', revision,
    options: [{ label: '登记为独立项目', value: 'register' }, { label: '保留原位置', value: 'keep' }, { label: '暂缓处理', value: 'defer' }],
  }
}

function response(json: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => json }
}

describe('memory maintenance notification controller', () => {
  it('按项目把待确认问题成组并保留服务端顺序', () => {
    const first = question('q1', 'p1', '项目一')
    const second = question('q2', 'p1', '项目一')
    const third = question('q3', 'p2', '项目二')
    const groups = groupMemoryMaintenanceQuestions([first, second, third])
    expect(groups.map(group => [group.projectKey, group.projectName, group.questions.map(item => item.id)]))
      .toEqual([['p1', '项目一', ['q1', 'q2']], ['p2', '项目二', ['q3']]])
  })

  it('解析合法响应并拒绝坏数据，重复问题只保留第一条', () => {
    const first = question('q1')
    expect(parseMemoryMaintenanceQuestionsResponse({ questions: [first, first] })).toEqual([first])
    expect(() => parseMemoryMaintenanceQuestionsResponse({ questions: [{ ...first, revision: 0 }] })).toThrow('格式无效')
    expect(() => parseMemoryMaintenanceQuestionsResponse({ questions: [{ ...first, options: [{ label: '', value: 'x' }] }] })).toThrow('格式无效')
  })

  it('解析维护状态响应中的 maintaining 与 subprojectMaintaining 标记，缺省时为 false', () => {
    expect(parseMemoryMaintenanceStateResponse({ questions: [question('q1')], maintaining: true, subprojectMaintaining: true })).toMatchObject({ maintaining: true, subprojectMaintaining: true })
    expect(parseMemoryMaintenanceStateResponse({ questions: [] })).toEqual({ questions: [], maintaining: false, subprojectMaintaining: false })
  })

  it('通过同源 GET 读取问题，通过同源 JSON POST 回复，并读取非 2xx 的 error', async () => {
    const fetchMock = vi.fn()
    fetchMock.mockResolvedValueOnce(response({ questions: [question('q1')] }))
    const api = createMemoryMaintenanceApi({ fetch: fetchMock as never })
    await expect(api.list()).resolves.toEqual([question('q1')])
    const getCall = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(getCall[0]).toBe(MEMORY_MAINTENANCE_PATH)
    expect(getCall[1]).toMatchObject({ method: 'GET', credentials: 'same-origin' })

    fetchMock.mockResolvedValueOnce(response({ ok: true }))
    await api.answer({ id: 'q1', revision: 3, choice: 'register' })
    const postCall = fetchMock.mock.calls[1] as [string, RequestInit]
    expect(postCall[0]).toBe(MEMORY_MAINTENANCE_PATH)
    expect(postCall[1]).toMatchObject({ method: 'POST', credentials: 'same-origin' })
    expect(postCall[1].headers).toMatchObject({ 'Content-Type': 'application/json' })
    expect(JSON.parse(String(postCall[1].body))).toEqual({ id: 'q1', revision: 3, choice: 'register' })

    fetchMock.mockResolvedValueOnce(response({ error: '问题已经变化，请刷新后重试' }, false, 409))
    const rejected = await api.answer({ id: 'q1', revision: 2, choice: 'keep' }).catch(error => error)
    expect(rejected).toBeInstanceOf(MemoryMaintenanceRequestError)
    expect(rejected.status).toBe(409)
    expect(rejected.message).toBe('问题已经变化，请刷新后重试')
  })

  it('初始加载取得待答问题，失败后保留原问题并给出加载错误', async () => {
    const list = vi.fn().mockResolvedValueOnce([question('q1')]).mockRejectedValueOnce(new Error('网络断开'))
    const controller = createMemoryMaintenanceController({ api: { list, answer: vi.fn() }, initialQuestions: [] })
    const listener = vi.fn()
    controller.subscribe(listener)
    await controller.refresh()
    expect(controller.getSnapshot()).toMatchObject({ questions: [question('q1')], loaded: true, loading: false, loadError: null })
    await controller.refresh()
    expect(controller.getSnapshot()).toMatchObject({ questions: [question('q1')], loading: false, loadError: '网络断开' })
    expect(listener).toHaveBeenCalled()
  })

  it('提交回复使用当前 revision，成功后移除问题；同一问题的并发回复只发出一次 POST', async () => {
    let release: () => void = () => {}
    const answer = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
    const controller = createMemoryMaintenanceController({ initialQuestions: [question('q1')], api: { list: vi.fn(async () => []), answer } })
    const first = controller.answer(question('q1'), 'register')
    const second = controller.answer(question('q1'), 'keep')
    expect(controller.getSnapshot().pendingIds).toEqual(['q1'])
    await expect(second).resolves.toBe(false)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith({ id: 'q1', revision: 1, choice: 'register' }, expect.any(AbortSignal))
    release()
    await expect(first).resolves.toBe(true)
    expect(controller.getSnapshot().questions).toEqual([])
    expect(controller.getSnapshot().pendingIds).toEqual([])
  })

  it('提交失败显示错误并释放抑制；409 冲突后自动刷新到新 revision', async () => {
    const first = question('q1', 'p1', '项目一', 1)
    const updated = { ...first, revision: 2 }
    const list = vi.fn().mockResolvedValueOnce([updated])
    const answer = vi.fn().mockRejectedValueOnce(new MemoryMaintenanceRequestError('修订已变化', 409)).mockRejectedValueOnce(new Error('网络失败'))
    const controller = createMemoryMaintenanceController({ initialQuestions: [first], api: { list, answer } })
    await expect(controller.answer(first, 'register')).resolves.toBe(false)
    expect(list).toHaveBeenCalledOnce()
    expect(controller.getSnapshot().questions[0].revision).toBe(2)
    expect(controller.getSnapshot().errors.q1).toBe('修订已变化')
    expect(controller.getSnapshot().pendingIds).toEqual([])
    await expect(controller.answer(updated, 'keep')).resolves.toBe(false)
    expect(controller.getSnapshot().errors.q1).toBe('网络失败')
  })

  it('批量登记只提交当前项目勾选且版本未变的目录，不代答其他问题', async () => {
    const first = { ...question('q1'), directoryName: 'docs' }
    const inputs = [first, { ...question('q2'), directoryName: 'tools' }, { ...question('q3', 'p2'), directoryName: 'docs' },
      { ...question('q4'), directoryName: 'old', revision: 2 }, { ...question('q5'), directoryName: 'later' }, question('q6'),
      { ...question('q7'), directoryName: 'custom', options: [...first.options, { value: 'other', label: '其他' }] }]
    const answer = vi.fn(async () => {})
    const controller = createMemoryMaintenanceController({ initialQuestions: parseMemoryMaintenanceQuestionsResponse({ questions: inputs }), api: { list: vi.fn(), answer } })
    controller.defer('q5')
    const selected = new Map(['q1', 'q3', 'q4', 'q5', 'q6', 'q7'].map(id => [id, 1]))
    await controller.submitDirectories('p1', selected, 'register')
    expect(answer).toHaveBeenCalledOnce()
    expect(answer).toHaveBeenCalledWith({ id: 'q1', revision: 1, choice: 'register' }, expect.any(AbortSignal))
    expect(controller.getSnapshot().questions.map(question => question.id)).toEqual(['q2', 'q3', 'q4', 'q5', 'q6', 'q7'])
    expect(() => parseMemoryMaintenanceQuestionsResponse({ questions: [{ ...first, directoryName: 8 }] })).toThrow('格式无效')
  })

  it('批量暂缓不提交，恢复后不登记只影响本次勾选项', async () => {
    const questions = ['a', 'b', 'c'].map(id => ({ ...question(id), directoryName: id }))
    const answer = vi.fn(async () => {})
    const controller = createMemoryMaintenanceController({ initialQuestions: questions, api: { list: vi.fn(), answer } })
    const selected = new Map([['a', 1], ['b', 1]])
    await controller.submitDirectories('p1', selected, 'defer')
    expect(controller.getSnapshot().deferredIds).toEqual(['a', 'b'])
    expect(answer).not.toHaveBeenCalled()
    controller.restore('b')
    await controller.submitDirectories('p1', selected, 'keep')
    expect(answer).toHaveBeenCalledOnce()
    expect(answer).toHaveBeenCalledWith({ id: 'b', revision: 1, choice: 'keep' }, expect.any(AbortSignal))
    expect(controller.getSnapshot().deferredIds).toEqual(['a'])
  })

  it('批量提交防止重复点击，部分失败时只重试剩下的目录', async () => {
    const questions = ['a', 'b'].map(id => ({ ...question(id), directoryName: id }))
    const answer = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('网络中断')).mockResolvedValueOnce(undefined)
    const controller = createMemoryMaintenanceController({ initialQuestions: questions, api: { list: vi.fn(), answer } })
    const selected = new Map([['a', 1], ['b', 1]])
    const submitted = controller.submitDirectories('p1', selected, 'register')
    expect(controller.getSnapshot().pendingIds).toEqual(['a', 'b'])
    await controller.submitDirectories('p1', selected, 'keep')
    await submitted
    expect(answer).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot()).toMatchObject({ questions: [questions[1]], errors: { b: '网络中断' }, pendingIds: [] })
    await controller.submitDirectories('p1', selected, 'register')
    expect(answer).toHaveBeenCalledTimes(3)
    expect(answer).toHaveBeenLastCalledWith({ id: 'b', revision: 1, choice: 'register' }, expect.any(AbortSignal))
    expect(controller.getSnapshot().questions).toHaveLength(0)
  })

  it('暂缓只是本地收起，不发 POST；恢复后重新显示且仍是原 revision 的未答问题', () => {
    const answer = vi.fn(async () => {})
    const controller = createMemoryMaintenanceController({ initialQuestions: [question('q1')], api: { list: vi.fn(), answer } })
    controller.defer('q1')
    expect(controller.getSnapshot().deferredIds).toEqual(['q1'])
    expect(controller.getSnapshot().questions).toHaveLength(1)
    expect(answer).not.toHaveBeenCalled()
    controller.restore('q1')
    expect(controller.getSnapshot().deferredIds).toEqual([])
  })

  it('卸载时中止读取并清掉 loading 与 pending 锁，迟到结果不写入', async () => {
    let signal: AbortSignal | undefined
    let rejectList: (value: unknown) => void = () => {}
    const list = vi.fn((received?: AbortSignal) => new Promise<never>((_resolve, reject) => { signal = received; rejectList = reject }))
    const controller = createMemoryMaintenanceController({ api: { list, answer: vi.fn() } })
    const stop = controller.start()
    expect(list).toHaveBeenCalledTimes(1)
    expect(controller.getSnapshot().loading).toBe(true)
    stop()
    expect(signal?.aborted).toBe(true)
    expect(controller.getSnapshot().loading).toBe(false)
    rejectList(new Error('aborted'))
    await Promise.resolve()
    expect(controller.getSnapshot().questions).toEqual([])
  })

  it('新建 controller 重新加载会恢复未答问题，证明已答问题不再返回时不会留在快照里', async () => {
    const list = vi.fn().mockResolvedValueOnce([question('q1'), question('q2')]).mockResolvedValueOnce([question('q2')])
    const first = createMemoryMaintenanceController({ api: { list, answer: vi.fn() } })
    await first.refresh()
    expect(first.getSnapshot().questions.map(item => item.id)).toEqual(['q1', 'q2'])
    const second = createMemoryMaintenanceController({ api: { list, answer: vi.fn() } })
    await second.refresh()
    expect(second.getSnapshot().questions.map(item => item.id)).toEqual(['q2'])
  })

  it('较晚返回的 GET 不能覆盖已经成功 POST 的删除', async () => {
    const initial = question('q1')
    let resolveList: (value: readonly MemoryMaintenanceQuestionDto[]) => void = () => {}
    const list = vi.fn(() => new Promise<readonly MemoryMaintenanceQuestionDto[]>(resolve => { resolveList = resolve }))
    const controller = createMemoryMaintenanceController({ initialQuestions: [initial], api: { list, answer: vi.fn(async () => {}) } })
    const refreshPromise = controller.refresh()
    await expect(controller.answer(initial, 'register')).resolves.toBe(true)
    expect(controller.getSnapshot().questions).toEqual([])
    resolveList([initial])
    await refreshPromise
    expect(controller.getSnapshot().questions).toEqual([])
    expect(controller.getSnapshot().loading).toBe(false)
  })

  it('页面可见时低频刷新，隐藏时暂停，回到前台立即刷新，停止后清理', async () => {
    vi.useFakeTimers()
    try {
      const refresh = vi.fn(async () => {})
      let visibilityState: DocumentVisibilityState = 'visible'
      const listeners = new Set<() => void>()
      const visibilityDocument = {
        get visibilityState() { return visibilityState },
        addEventListener: (_type: 'visibilitychange', listener: () => void) => { listeners.add(listener) },
        removeEventListener: (_type: 'visibilitychange', listener: () => void) => { listeners.delete(listener) },
      }
      const setVisibility = (next: DocumentVisibilityState): void => {
        visibilityState = next
        for (const listener of listeners) listener()
      }
      const stop = startMemoryMaintenanceVisibleRefresh({ refresh }, visibilityDocument)
      await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS)
      expect(refresh).toHaveBeenCalledTimes(1)
      setVisibility('hidden')
      await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS * 3)
      expect(refresh).toHaveBeenCalledTimes(1)
      setVisibility('visible')
      expect(refresh).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS)
      expect(refresh).toHaveBeenCalledTimes(3)
      stop()
      expect(listeners.size).toBe(0)
      await vi.advanceTimersByTimeAsync(MEMORY_MAINTENANCE_VISIBLE_REFRESH_MS * 3)
      expect(refresh).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('持久维护问题的界面文案同时提供中英文', () => {
    const keys = ['memoryMaintenanceTitle', 'memoryMaintenanceImpact', 'memoryMaintenanceOptions', 'memoryMaintenanceSubmitFailed',
      'memoryMaintenanceOptionAcceptLabel', 'memoryMaintenanceOptionAcceptImpact', 'memoryMaintenanceLoading'] as const
    for (const key of keys) {
      expect(zh[key]).toBeTruthy()
      expect(en[key]).toBeTruthy()
    }
    expect(zh.memoryMaintenanceOptionAcceptLabel).toBe('按建议处理')
  })
})
