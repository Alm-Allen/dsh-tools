export interface ArchivedSessionSummaryLike {
  readonly id: string
  readonly displayTitle?: string
  readonly title?: string
  readonly updatedAt?: number
}

export interface ArchivedWorkspaceLike {
  readonly workspaceId: string
  readonly title: string
  readonly sessionIds: readonly string[]
}

export interface ArchivedSessionRow {
  readonly sessionId: string
  readonly name: string
  readonly workspaceId: string | null
  readonly workspaceTitle: string | null
  readonly updatedAt: number | null
}

export interface ArchivedSessionGroup {
  readonly key: string
  readonly title: string | null
  readonly rows: readonly ArchivedSessionRow[]
}

export function sameArchivedSessionList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/** 按已归档顺序列出会话，并从工作区会话目录取得所属项目。 */
export function groupArchivedSessions(
  archivedSessionIds: readonly string[],
  workspaceList: readonly ArchivedWorkspaceLike[],
  sessionsById: Readonly<Record<string, ArchivedSessionSummaryLike | undefined>>,
): readonly ArchivedSessionGroup[] {
  const workspaceIdBySession = new Map<string, string>()
  const workspaceTitleById = new Map<string, string>()
  for (const workspace of workspaceList) {
    workspaceTitleById.set(workspace.workspaceId, workspace.title)
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceIdBySession.has(sessionId)) workspaceIdBySession.set(sessionId, workspace.workspaceId)
    }
  }
  const groups = new Map<string, ArchivedSessionRow[]>()
  for (const sessionId of archivedSessionIds) {
    const summary = sessionsById[sessionId]
    const workspaceId = workspaceIdBySession.get(sessionId) ?? null
    const key = workspaceId ?? '__none__'
    const row: ArchivedSessionRow = {
      sessionId,
      name: summary?.displayTitle?.trim() || summary?.title?.trim() || sessionId,
      workspaceId,
      workspaceTitle: workspaceId === null ? null : workspaceTitleById.get(workspaceId) ?? null,
      updatedAt: typeof summary?.updatedAt === 'number' ? summary.updatedAt : null,
    }
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [row])
    else group.push(row)
  }
  const ordered: ArchivedSessionGroup[] = []
  for (const workspace of workspaceList) {
    const rows = groups.get(workspace.workspaceId)
    if (rows !== undefined) ordered.push({ key: workspace.workspaceId, title: workspace.title, rows })
  }
  const unassigned = groups.get('__none__')
  if (unassigned !== undefined) ordered.push({ key: '__none__', title: null, rows: unassigned })
  return ordered
}

export interface ArchivedMutationAttempt {
  readonly sessionId: string
  readonly ok: boolean
  readonly permissionDenied?: true
  readonly error?: string
}

export interface ArchivedMutationOutcome {
  readonly attempts: readonly ArchivedMutationAttempt[]
  readonly succeeded: number
  readonly failed: number
}

export interface ArchivedMutationHandlers<SessionIdValue extends string = string> {
  readonly canUnarchive: (sessionId: SessionIdValue) => boolean
  readonly canDelete: (sessionId: SessionIdValue) => boolean
  readonly unarchiveSession: (sessionId: SessionIdValue) => Promise<void>
  readonly deleteSession: (sessionId: SessionIdValue) => Promise<readonly string[]>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function outcomeOf(attempts: readonly ArchivedMutationAttempt[]): ArchivedMutationOutcome {
  const succeeded = attempts.filter(attempt => attempt.ok).length
  return { attempts, succeeded, failed: attempts.length - succeeded }
}

export async function restoreArchivedSessions<SessionIdValue extends string>(
  sessionIds: readonly SessionIdValue[],
  handlers: Pick<ArchivedMutationHandlers<SessionIdValue>, 'canUnarchive' | 'unarchiveSession'>,
): Promise<ArchivedMutationOutcome> {
  const attempts: ArchivedMutationAttempt[] = []
  for (const sessionId of sessionIds) {
    try {
      if (!handlers.canUnarchive(sessionId)) {
        attempts.push({ sessionId, ok: false, permissionDenied: true })
        continue
      }
      await handlers.unarchiveSession(sessionId)
      attempts.push({ sessionId, ok: true })
    } catch (error) {
      attempts.push({ sessionId, ok: false, error: errorMessage(error) })
    }
  }
  return outcomeOf(attempts)
}

export async function deleteArchivedSessions<SessionIdValue extends string>(
  sessionIds: readonly SessionIdValue[],
  handlers: Pick<ArchivedMutationHandlers<SessionIdValue>, 'canDelete' | 'deleteSession'>,
): Promise<ArchivedMutationOutcome> {
  const attempts: ArchivedMutationAttempt[] = []
  // 删除根会话会一并删除其子代理和侧对话，已随前一次删除消失的目标不能再次提交。
  const alreadyDeleted = new Set<string>()
  for (const sessionId of sessionIds) {
    if (alreadyDeleted.has(sessionId)) {
      attempts.push({ sessionId, ok: true })
      continue
    }
    try {
      if (!handlers.canDelete(sessionId)) {
        attempts.push({ sessionId, ok: false, permissionDenied: true })
        continue
      }
      const deletedSessionIds = await handlers.deleteSession(sessionId)
      for (const deletedId of deletedSessionIds) alreadyDeleted.add(deletedId)
      attempts.push({ sessionId, ok: alreadyDeleted.has(sessionId) })
    } catch (error) {
      attempts.push({ sessionId, ok: false, error: errorMessage(error) })
    }
  }
  return outcomeOf(attempts)
}
