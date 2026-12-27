import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomeDir } from '../home.ts'
import {
  MemoryProjectIdentityConflictError, MemoryProjectIdentityError, MemoryProjectPathError,
  MemoryProjectRegistrationConflictError, createProjectIdentityMarker, directoryIdentityForPath,
  findProjectIdentityRecord, normalizeProjectId, projectKeyForId, readProjectIdentityMarker,
  readProjectIdentityRegistry, replaceProjectIdentityMarker, undoProjectIdentityMarker, withProjectIdentityLock,
  writeProjectIdentityRegistry, type StoredProjectIdentity,
} from './identity.ts'
import { memoryDatabasePath, memoryProjectMetadataPath, memoryStorageDir, normalizeProjectPath, normalizeProjectRoot, MemoryProjectRootError, type NormalizedProjectRoot } from './project-root.ts'
import { MemoryVectorExtensionError, SqliteMemoryStore, type MemoryListOptions, type MemoryUpdateInput, type MemoryVectorSearchOptions, type MemoryWriteInput, type MemoryHit, type MemoryOverview, type MemoryRecord } from './store.ts'

interface MemoryAgentLike {
  id?: unknown
  session?: { id?: unknown; header?: { cwd?: unknown; origin?: unknown }; deriveMessages?: () => unknown }
}

interface WorkingDirectoryLike { get?(session: unknown): unknown }

export interface MemoryProjectContext extends NormalizedProjectRoot {
  readonly id: string
  readonly project: string
  readonly store: SqliteMemoryStore
}

export interface MemoryProjectSummary {
  readonly projectKey: string
  readonly projectId: string | null
  readonly rootPath: string | null
  readonly count: number
  readonly updatedAt: number | null
}

export interface MemoryMaintenanceDirectChild {
  readonly projectKey: string
  readonly name: string
  readonly rootPath: string
}

export interface MemoryProjectRegistrationTarget {
  readonly id: string | null
  readonly project: string
  readonly path: string
  readonly directoryIdentity: string
}

export interface MemoryProjectRegistrationSnapshot {
  readonly sessionId: string | null
  readonly projectId: string | null
  readonly rootIdentity: string
  readonly rootPath: string
  readonly projects: readonly string[]
  readonly targets: readonly MemoryProjectRegistrationTarget[]
}

export interface MemoryServiceOptions {
  readonly home?: () => string
  readonly now?: () => number
}

function normalizeProjectRelativePath(value: unknown): string {
  if (typeof value !== 'string') throw new MemoryProjectPathError('项目路径必须是相对路径字符串。')
  const raw = value.trim()
  if (raw === '' || raw === '.') throw new MemoryProjectPathError('项目路径必须是当前项目下的子目录。')
  if (raw.includes('\0')) throw new MemoryProjectPathError('项目路径不能包含空字符。')
  const unified = raw.replaceAll('\\', '/')
  if (path.posix.isAbsolute(unified) || path.win32.isAbsolute(raw) || /^[a-zA-Z]:/.test(unified)) {
    throw new MemoryProjectPathError(`项目路径必须是相对路径：${raw}`)
  }
  const segments: string[] = []
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') throw new MemoryProjectPathError(`项目路径不能包含 ..：${raw}`)
    if (segment.toLowerCase() === '.dsh') throw new MemoryProjectPathError(`项目路径不能包含 .dsh：${raw}`)
    segments.push(segment)
  }
  if (segments.length === 0) throw new MemoryProjectPathError(`项目路径无效：${raw}`)
  return normalizeProjectPath(segments.join(path.sep)).split(path.sep).join('/')
}

function relativeInside(rootPath: string, targetPath: string): string | undefined {
  const relative = path.relative(normalizeProjectPath(rootPath), normalizeProjectPath(targetPath))
  if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined
  return relative.split(path.sep).join('/')
}

/** Agent 只能访问当前项目和直接子项目：相对当前项目根的路径只能有一个路径段。 */
function isDirectChildRelative(relative: string): boolean {
  return relative !== '' && !relative.includes('/')
}

/** 仅当登记路径消失时查找同级改名线索，不递归扫描，也不跟随链接跳出原目录。 */
async function siblingDirectories(parent: string): Promise<Map<string, string>> {
  const result = new Map<string, string>()
  try {
    if (normalizeProjectPath(await realpath(parent)) !== parent) return result
    for (const child of await readdir(parent, { withFileTypes: true })) {
      if (!child.isDirectory() || child.isSymbolicLink() || child.name.toLowerCase() === '.dsh') continue
      const candidate = path.join(parent, child.name)
      try { result.set(await directoryIdentityForPath(candidate), candidate) } catch { /* 不可读或已移走 */ }
    }
  } catch { /* 上级目录本身已移走或不可读 */ }
  return result
}

/** Resolves a Session's authoritative working directory into one project-scoped SQLite store. */
export class MemoryService {
  private readonly stores = new Map<string, SqliteMemoryStore>()
  private readonly maintenanceChangeListeners = new Set<(projectKey: string) => void>()
  private readonly home: () => string
  private readonly now?: () => number
  constructor(private readonly ctx: Context, options: MemoryServiceOptions = {}) {
    this.home = options.home ?? dshHomeDir
    this.now = options.now
  }

  private nowValue(): number { return this.now === undefined ? Date.now() : this.now() }

  private rootCandidateFor(agent: MemoryAgentLike): string | undefined {
    const session = agent.session
    if (session === undefined) return undefined
    try {
      const workingDirectory = this.ctx.get('workingDirectory') as WorkingDirectoryLike | undefined
      const value = workingDirectory?.get?.(session)
      if (typeof value === 'string' && value.trim() !== '') return value
    } catch { /* fall through to the Session header below */ }
    const cwd = session.header?.cwd
    return typeof cwd === 'string' && cwd.trim() !== '' ? cwd : undefined
  }

  private sessionIdFor(agentInput: unknown): string | null {
    const agent = agentInput as MemoryAgentLike | undefined
    const sessionId = agent?.session?.id
    if (typeof sessionId === 'string' && sessionId !== '') return sessionId
    if (typeof agent?.id === 'string' && agent.id !== '') return agent.id
    return null
  }

  private contextFromRecord(record: StoredProjectIdentity, project: string): MemoryProjectContext {
    const projectKey = projectKeyForId(record.id)
    if (projectKey === undefined) throw new MemoryProjectIdentityError(`项目身份无效：${record.id}`)
    return { canonicalPath: record.rootPath, projectKey, id: record.id, project, store: this.getStore(projectKey) }
  }

  private saveRecordRootPath(id: string, rootPath: string): void {
    const registry = readProjectIdentityRegistry(this.home())
    const record = registry.identities[id]
    if (record === undefined || normalizeProjectPath(record.rootPath) === normalizeProjectPath(rootPath)) return
    const now = this.nowValue()
    // 整个目录改名时同步更新下级的位置线索。每次访问仍要核验真实路径、标记和目录身份。
    for (const child of Object.values(registry.identities)) {
      const relative = relativeInside(record.rootPath, child.rootPath)
      if (relative) registry.identities[child.id] = { ...child, rootPath: path.join(rootPath, relative), updatedAt: now }
    }
    registry.identities[id] = { ...record, rootPath, updatedAt: now }
    writeProjectIdentityRegistry(registry, this.home())
  }

  private async sessionRoot(agentInput: unknown): Promise<{ rootPath: string; record?: StoredProjectIdentity }> {
    const agent = agentInput as MemoryAgentLike | undefined
    const candidate = agent === undefined ? undefined : this.rootCandidateFor(agent)
    if (candidate === undefined) throw new MemoryProjectRootError('当前会话没有可靠的项目根，无法访问记忆。')
    const { canonicalPath } = await normalizeProjectRoot(candidate)
    const nearest = await this.findNearestIdentity(canonicalPath)
    if (!nearest) return { rootPath: canonicalPath }
    return { rootPath: nearest.rootPath, record: await this.confirmIdentityLocation(nearest) }
  }

  private async findNearestIdentity(startPath: string): Promise<{ rootPath: string; id: string } | undefined> {
    const knownRoots = new Set(Object.values(readProjectIdentityRegistry(this.home()).identities).map(record => record.rootPath))
    let current = startPath
    for (;;) {
      const id = await readProjectIdentityMarker(current)
      if (id !== undefined) return { rootPath: current, id }
      if (knownRoots.has(current)) throw new MemoryProjectIdentityError('项目身份标记缺失，请在记忆管理页重新关联目录。')
      const parent = path.dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  }

  private async confirmIdentityLocation(nearest: { rootPath: string; id: string }): Promise<StoredProjectIdentity> {
    const registry = readProjectIdentityRegistry(this.home())
    const record = registry.identities[nearest.id]
    if (record === undefined) throw new MemoryProjectIdentityError('项目身份未登记，不能仅凭目录内标记访问记忆。')
    const currentIdentity = await directoryIdentityForPath(nearest.rootPath)
    if (currentIdentity !== record.directoryIdentity) {
      throw new MemoryProjectIdentityConflictError('检测到重复或已替换的项目身份，请先解决项目身份冲突。')
    }
    if (normalizeProjectPath(record.rootPath) !== normalizeProjectPath(nearest.rootPath)) {
      this.saveRecordRootPath(record.id, nearest.rootPath)
      return { ...record, rootPath: nearest.rootPath }
    }
    return record
  }

  private async resolveAccessibleRecord(rootPath: string, relative: string): Promise<StoredProjectIdentity | undefined> {
    if (!isDirectChildRelative(relative)) return undefined
    const candidate = path.join(rootPath, ...relative.split('/'))
    let real: string
    try { real = await realpath(candidate) } catch { return undefined }
    if (relativeInside(rootPath, real) !== relative) return undefined
    const id = await readProjectIdentityMarker(real)
    if (!id) return undefined
    return await this.confirmIdentityLocation({ rootPath: normalizeProjectPath(real), id })
  }

  private async resolveContext(agentInput: unknown, project?: string): Promise<MemoryProjectContext | undefined> {
    const { rootPath, record } = await this.sessionRoot(agentInput)
    if (project === undefined || project === '.') return record && this.contextFromRecord(record, '.')
    const relative = normalizeProjectRelativePath(project)
    const found = await this.resolveAccessibleRecord(rootPath, relative)
    if (!found) throw new MemoryProjectRootError(`当前会话没有可访问的已登记子项目：${relative}`)
    return this.contextFromRecord(found, relative)
  }

  async contextFor(agentInput: unknown, project?: string): Promise<MemoryProjectContext> {
    const context = await this.resolveContext(agentInput, project)
    if (context === undefined) throw new MemoryProjectRootError('当前 Session 没有已登记的项目记忆。')
    return context
  }

  /** 显式登记前创建当前根的 UUID 身份，不写任何记忆记录。 */
  async ensureProjectContext(agentInput: unknown): Promise<MemoryProjectContext> {
    return await withProjectIdentityLock(async () => {
      const { rootPath, record } = await this.sessionRoot(agentInput)
      if (record) return this.contextFromRecord(record, '.')
      const id = randomUUID()
      await this.commitIdentities([{ id, rootPath, directoryIdentity: await directoryIdentityForPath(rootPath) }])
      return this.contextFromRecord(readProjectIdentityRegistry(this.home()).identities[id]!, '.')
    })
  }

  async findContext(agentInput: unknown, project?: string): Promise<MemoryProjectContext | undefined> {
    return await this.resolveContext(agentInput, project)
  }

  existingStore(projectKey: string): SqliteMemoryStore | undefined {
    return existsSync(memoryDatabasePath(projectKey, this.home())) ? this.getStore(projectKey) : undefined
  }

  getStore(projectKey: string): SqliteMemoryStore {
    const filePath = memoryDatabasePath(projectKey, this.home())
    let store = this.stores.get(filePath)
    if (store === undefined) {
      store = new SqliteMemoryStore({
        filePath, projectKey,
        ...(this.now === undefined ? {} : { now: this.now }),
        onChange: () => this.notifyMaintenanceChange(projectKey),
      })
      this.stores.set(filePath, store)
    }
    return store
  }

  projectKeyForId(projectId: string): string | undefined { return projectKeyForId(projectId) }

  projectIdentity(projectKey: string): { id: string; rootPath: string | null } | undefined {
    const record = findProjectIdentityRecord(readProjectIdentityRegistry(this.home()), projectKey)
    if (record === undefined) return undefined
    return { id: record.id, rootPath: record.rootPath || null }
  }

  /** 订阅本地记录变化和直接子项目注册；监听器抛错不会影响原操作。 */
  onMaintenanceChange(listener: (projectKey: string) => void): () => void {
    this.maintenanceChangeListeners.add(listener)
    return () => { this.maintenanceChangeListeners.delete(listener) }
  }

  private notifyMaintenanceChange(projectKey: string): void {
    for (const listener of [...this.maintenanceChangeListeners]) {
      try { listener(projectKey) } catch { /* 订阅方的错误不能破坏原操作 */ }
    }
  }

  async maintenanceAgent(projectKey: string) {
    const identity = this.projectIdentity(projectKey)
    if (identity?.rootPath == null) throw new MemoryProjectRootError('维护项目未登记。')
    const agent = { session: { id: 'memory-maintenance:' + projectKey, header: { cwd: identity.rootPath } } }
    if ((await this.findContext(agent))?.projectKey !== projectKey) throw new MemoryProjectRootError('维护项目身份已变化。')
    return agent
  }

  async maintenanceDirectChildren(projectKey: string): Promise<MemoryMaintenanceDirectChild[]> {
    const agent = await this.maintenanceAgent(projectKey)
    const accessible = await this.accessibleProjects(agent)
    const children: MemoryMaintenanceDirectChild[] = []
    for (const item of accessible) {
      if (item.project === '.') continue
      const context = await this.findContext(agent, item.project)
      if (context !== undefined) children.push({ projectKey: context.projectKey, name: item.project, rootPath: context.canonicalPath })
    }
    return children
  }

  listProjects(): MemoryProjectSummary[] {
    let fileNames: string[]
    try { fileNames = readdirSync(memoryStorageDir(this.home())) } catch { return [] }
    const registry = readProjectIdentityRegistry(this.home())
    const byKey = new Map(Object.values(registry.identities).map(record => [projectKeyForId(record.id)!, record] as const))
    const keys = new Set(byKey.keys())
    for (const name of fileNames) {
      if (/^[0-9a-f]{64}\.sqlite$/.test(name)) keys.add(name.slice(0, -7))
    }
    const summaryList: MemoryProjectSummary[] = []
    for (const projectKey of keys) {
      try {
        const record = byKey.get(projectKey)
        const store = this.existingStore(projectKey)
        const count = store?.count() ?? 0
        if (!record && count === 0) continue
        const latest = store?.list({ limit: 1 })[0]
        let rootPath: string | null = record?.rootPath ?? null
        if (record === undefined) {
          try {
            const parsed = JSON.parse(readFileSync(memoryProjectMetadataPath(projectKey, this.home()), 'utf8')) as { rootPath?: unknown }
            if (typeof parsed.rootPath === 'string') rootPath = parsed.rootPath
          } catch { /* 旧库可能还没有根路径元数据 */ }
        }
        summaryList.push({ projectKey, projectId: record?.id ?? null, rootPath, count, updatedAt: latest?.updatedAt ?? null })
      } catch (error) {
        if (error instanceof MemoryVectorExtensionError) throw error
        // 单个损坏的库不阻塞其它项目
      }
    }
    return summaryList.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.projectKey.localeCompare(right.projectKey))
  }

  async write(agentInput: unknown, input: MemoryWriteInput, project?: string): Promise<MemoryRecord> {
    const agent = agentInput as MemoryAgentLike | undefined
    const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
    const context = project === undefined || project === '.'
      ? await this.ensureProjectContext(agentInput)
      : await this.contextFor(agentInput, project)
    return context.store.write({ ...input, ...(input.sourceSessionId === undefined && sessionId !== '' ? { sourceSessionId: sessionId } : {}) })
  }

  async validateProjects(agentInput: unknown, projects: readonly string[]): Promise<string[]> {
    return [...(await this.snapshotProjectRegistration(agentInput, projects)).projects]
  }

  async snapshotProjectRegistration(agentInput: unknown, projects: readonly string[]): Promise<MemoryProjectRegistrationSnapshot> {
    if (!Array.isArray(projects) || projects.length === 0) throw new MemoryProjectPathError('请提供要登记的子目录。')
    const { rootPath, record } = await this.sessionRoot(agentInput)
    const normalized = [...new Set(projects.map(normalizeProjectRelativePath))]
    const targets: MemoryProjectRegistrationTarget[] = []
    for (const project of normalized) {
      const candidate = path.join(rootPath, project)
      let real: string
      try { real = await realpath(candidate) } catch { throw new MemoryProjectPathError(`项目子目录不存在：${project}`) }
      if (relativeInside(rootPath, real) !== project) throw new MemoryProjectPathError(`项目子目录越出当前项目根或指向其他目录：${project}`)
      const directoryIdentity = await directoryIdentityForPath(real)
      const id = await readProjectIdentityMarker(real)
      if (id) await this.confirmIdentityLocation({ rootPath: normalizeProjectPath(real), id })
      targets.push({ project, path: real, directoryIdentity, id: id ?? null })
    }
    return {
      sessionId: this.sessionIdFor(agentInput), projectId: record?.id ?? null,
      rootPath, rootIdentity: await directoryIdentityForPath(rootPath), projects: normalized, targets,
    }
  }

  async registerProjects(agentInput: unknown, projects: readonly string[], expected?: MemoryProjectRegistrationSnapshot): Promise<string[]> {
    return await withProjectIdentityLock(async () => {
      const current = await this.snapshotProjectRegistration(agentInput, projects)
      if (expected) {
        if (current.sessionId !== expected.sessionId || current.projectId !== expected.projectId
          || current.rootPath !== expected.rootPath || current.rootIdentity !== expected.rootIdentity) {
          throw new MemoryProjectRegistrationConflictError('会话或项目根已切换，请重新确认。')
        }
        if (current.projects.length !== expected.projects.length || current.targets.some((item, index) => {
          const previous = expected.targets[index]
          return item.project !== expected.projects[index] || item.path !== previous?.path
            || item.directoryIdentity !== previous.directoryIdentity || item.id !== previous.id
        })) throw new MemoryProjectRegistrationConflictError('候选目录已变化，请重新确认。')
      }
      const additions = current.targets.filter(item => !item.id).map(item => ({
        id: randomUUID(), rootPath: normalizeProjectPath(item.path), directoryIdentity: item.directoryIdentity,
      }))
      if (current.projectId === null) additions.unshift({ id: randomUUID(), rootPath: current.rootPath, directoryIdentity: current.rootIdentity })
      if (additions.length) await this.commitIdentities(additions)
      if (additions.length > 0) {
        const rootId = current.projectId ?? additions.find(item => normalizeProjectPath(item.rootPath) === current.rootPath)?.id
        const hasNewChild = additions.some(item => normalizeProjectPath(item.rootPath) !== current.rootPath)
        if (rootId !== undefined && hasNewChild) {
          const rootKey = projectKeyForId(rootId)!
          const rootStore = this.existingStore(rootKey)
          if (rootStore !== undefined) {
            rootStore.requestMaintenanceFullReview()
            this.notifyMaintenanceChange(rootKey)
          }
        }
      }
      return [...current.projects]
    })
  }

  async accessibleProjects(agentInput: unknown): Promise<Array<{ project: string; count: number }>> {
    const { rootPath, record } = await this.sessionRoot(agentInput)
    const countFor = (id: string) => this.existingStore(projectKeyForId(id)!)?.count() ?? 0
    const result = record ? [{ project: '.', count: countFor(record.id) }] : []
    const siblings = new Map<string, Map<string, string>>()
    let registry = readProjectIdentityRegistry(this.home())
    // 先处理上级：改名会同步更新其已登记下级的路径。
    const entries = Object.values(registry.identities).sort((a, b) => a.rootPath.length - b.rootPath.length)
    for (const original of entries) {
      const entry = registry.identities[original.id]
      if (!entry) continue
      let relative = relativeInside(rootPath, entry.rootPath)
      if (!relative || !isDirectChildRelative(relative)) continue
      if (!existsSync(entry.rootPath)) {
        const parent = path.dirname(entry.rootPath)
        if (!siblings.has(parent)) siblings.set(parent, await siblingDirectories(parent))
        const renamed = siblings.get(parent)?.get(entry.directoryIdentity)
        relative = renamed && relativeInside(rootPath, renamed)
        if (!relative || !isDirectChildRelative(relative)) continue
      }
      try {
        const found = await this.resolveAccessibleRecord(rootPath, normalizeProjectRelativePath(relative))
        if (found?.id !== entry.id) continue
        if (found.rootPath !== entry.rootPath) registry = readProjectIdentityRegistry(this.home())
      } catch (error) {
        if (error instanceof MemoryProjectIdentityError || error instanceof MemoryProjectPathError) continue
        throw error
      }
      result.push({ project: relative, count: countFor(entry.id) })
    }
    return result.sort((left, right) => left.project === '.' ? -1 : right.project === '.' ? 1 : left.project.localeCompare(right.project))
  }

  /** 登记、重新关联和复制共用同一写入边界。导入失败时只撤销本次变更，不能删除目录已有标记。 */
  private async commitIdentities(
    updates: readonly { id: string; rootPath: string; directoryIdentity: string; replaceId?: string }[],
    onBound?: (key: string) => void,
  ): Promise<void> {
    const changes: Array<() => Promise<void>> = []
    try {
      for (const { id, rootPath, directoryIdentity, replaceId } of updates) {
        if (normalizeProjectPath(await realpath(rootPath)) !== rootPath || await directoryIdentityForPath(rootPath) !== directoryIdentity) {
          throw new MemoryProjectRegistrationConflictError('目标目录已变化，请重新确认。')
        }
        const marker = await readProjectIdentityMarker(rootPath)
        if (marker === id) continue
        if (marker && marker === replaceId) {
          await replaceProjectIdentityMarker(rootPath, id, marker)
          changes.push(() => replaceProjectIdentityMarker(rootPath, marker, id))
          continue
        }
        if (marker) throw new MemoryProjectIdentityConflictError('目录已有不同的项目身份。')
        const created = await createProjectIdentityMarker(rootPath, id)
        if (!created.created) throw new MemoryProjectIdentityConflictError('目录标记已变化，请重新确认。')
        changes.push(() => undoProjectIdentityMarker(rootPath, id))
      }
      const registry = readProjectIdentityRegistry(this.home())
      const identities = { ...registry.identities }
      const now = this.nowValue()
      for (const { id, rootPath, directoryIdentity } of updates) {
        if (Object.values(identities).some(record => record.id !== id && record.directoryIdentity === directoryIdentity)) {
          throw new MemoryProjectIdentityConflictError('该目录已绑定其他项目身份。')
        }
        identities[id] = { id, rootPath, directoryIdentity, createdAt: identities[id]?.createdAt ?? now, updatedAt: now }
      }
      writeProjectIdentityRegistry({ version: 1, identities }, this.home())
      if (onBound) {
        changes.push(async () => writeProjectIdentityRegistry(registry, this.home()))
        onBound(projectKeyForId(updates[0]!.id)!)
      }
    } catch (error) {
      let rollbackFailed = false
      for (const undo of changes.reverse()) {
        try { await undo() } catch { rollbackFailed = true }
      }
      if (rollbackFailed) throw new MemoryProjectIdentityError('写入失败，部分目录关联未能还原，请检查项目标记和记忆管理页。')
      throw error
    }
  }

  async bindProject(projectIdInput: string, rootPathInput: string, onBound?: (key: string) => void): Promise<string> {
    const id = normalizeProjectId(projectIdInput)
    return await withProjectIdentityLock(async () => {
      const { canonicalPath: rootPath } = await normalizeProjectRoot(rootPathInput)
      const directoryIdentity = await directoryIdentityForPath(rootPath)
      await this.commitIdentities([{ id, rootPath, directoryIdentity }], onBound)
      return projectKeyForId(id)!
    })
  }

  async forkProjectIdentity(sourceProjectKey: string, rootPathInput: string, onBound?: (key: string) => void): Promise<{ id: string; projectKey: string }> {
    return await withProjectIdentityLock(async () => {
      const source = findProjectIdentityRecord(readProjectIdentityRegistry(this.home()), sourceProjectKey)
      if (!source) throw new MemoryProjectIdentityError('源项目身份不存在。')
      const { canonicalPath: rootPath } = await normalizeProjectRoot(rootPathInput)
      const directoryIdentity = await directoryIdentityForPath(rootPath)
      if (directoryIdentity === source.directoryIdentity) throw new MemoryProjectIdentityConflictError('不能把原项目目录本身分配为新身份。')
      const id = randomUUID()
      await this.commitIdentities([{ id, rootPath, directoryIdentity, replaceId: source.id }], onBound)
      return { id, projectKey: projectKeyForId(id)! }
    })
  }

  private async storeFor(agentInput: unknown, project?: string): Promise<SqliteMemoryStore> { return (await this.contextFor(agentInput, project)).store }

  private async readStoreFor(agentInput: unknown, project?: string): Promise<SqliteMemoryStore | undefined> { return (await this.findContext(agentInput, project))?.store }

  async get(agentInput: unknown, id: string, project?: string): Promise<MemoryRecord | undefined> { return (await this.readStoreFor(agentInput, project))?.get(id) }
  async list(agentInput: unknown, options: MemoryListOptions = {}, project?: string): Promise<MemoryRecord[]> { return (await this.readStoreFor(agentInput, project))?.list(options) ?? [] }
  async getOverview(agentInput: unknown, project?: string): Promise<MemoryOverview> { return (await this.readStoreFor(agentInput, project))?.getOverview() ?? { total: 0, tagCounts: [], untaggedCount: 0 } }
  async update(agentInput: unknown, id: string, patch: MemoryUpdateInput, project?: string): Promise<MemoryRecord> { return (await this.storeFor(agentInput, project)).update(id, patch) }
  async delete(agentInput: unknown, id: string, project?: string): Promise<boolean> { return (await this.storeFor(agentInput, project)).delete(id) }
  async searchFullText(agentInput: unknown, query: string, options: Omit<Parameters<SqliteMemoryStore['searchFullText']>[1], 'query'> = {}, project?: string): Promise<MemoryHit[]> { return (await this.readStoreFor(agentInput, project))?.searchFullText(query, options) ?? [] }
  async searchVector(agentInput: unknown, query: string, options: MemoryVectorSearchOptions = {}, project?: string): Promise<MemoryHit[]> { return (await this.readStoreFor(agentInput, project))?.searchVector(query, options) ?? [] }
  async clear(agentInput: unknown, project?: string): Promise<number> { return (await this.storeFor(agentInput, project)).clear() }
  async exportData(agentInput: unknown, project?: string) { return (await this.storeFor(agentInput, project)).exportData() }
  async reindex(agentInput: unknown, project?: string): Promise<number> { return (await this.storeFor(agentInput, project)).reindexEmbeddings() }

  close(): void {
    for (const store of this.stores.values()) store.close()
    this.stores.clear()
  }
}
