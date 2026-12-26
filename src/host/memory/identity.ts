import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { dshHomeDir } from '../home.ts'
import { MemoryProjectRootError, normalizeProjectPath } from './project-root.ts'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const IDENTITY_DIRECTORY = '.dsh'
const IDENTITY_FILE = 'memory-id'
const REGISTRY_VERSION = 1

export class MemoryProjectPathError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryProjectPathError' }
}

export class MemoryProjectIdentityError extends MemoryProjectRootError {
  constructor(message: string) { super(message); this.name = 'MemoryProjectIdentityError' }
}

export class MemoryProjectIdentityConflictError extends MemoryProjectIdentityError {
  constructor(message: string) { super(message); this.name = 'MemoryProjectIdentityConflictError' }
}

export class MemoryProjectRegistrationConflictError extends MemoryProjectIdentityError {
  constructor(message: string) { super(message); this.name = 'MemoryProjectRegistrationConflictError' }
}

export interface StoredProjectIdentity {
  readonly id: string
  readonly rootPath: string
  readonly directoryIdentity: string
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ProjectIdentityRegistry {
  readonly version: 1
  readonly identities: Record<string, StoredProjectIdentity>
}

export function normalizeProjectId(value: unknown): string {
  if (typeof value !== 'string') throw new MemoryProjectIdentityError('项目身份必须是 UUID。')
  const id = value.trim().toLowerCase()
  if (!UUID_PATTERN.test(id)) throw new MemoryProjectIdentityError(`项目身份不是有效的 UUID：${String(value)}`)
  return id
}

export function projectKeyForId(projectId: string): string | undefined {
  if (typeof projectId !== 'string') return undefined
  const id = projectId.trim().toLowerCase()
  if (!UUID_PATTERN.test(id)) return undefined
  return createHash('sha256').update(id, 'utf8').digest('hex')
}

export function memoryIdentityRegistryPath(home: string = dshHomeDir()): string {
  return path.join(home, 'storages', 'dsh-tools-memory', 'project-identities.json')
}

function emptyRegistry(): ProjectIdentityRegistry {
  return { version: REGISTRY_VERSION, identities: {} }
}

export function readProjectIdentityRegistry(home: string = dshHomeDir()): ProjectIdentityRegistry {
  let text: string
  try { text = readFileSync(memoryIdentityRegistryPath(home), 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyRegistry()
    throw new MemoryProjectIdentityError('无法读取项目身份注册表。')
  }
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new MemoryProjectIdentityError('项目身份注册表不是有效的 JSON。') }
  if (parsed === null || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== REGISTRY_VERSION) {
    throw new MemoryProjectIdentityError('项目身份注册表版本无效。')
  }
  const identities = (parsed as { identities?: unknown }).identities
  if (identities === null || typeof identities !== 'object' || Array.isArray(identities)) {
    throw new MemoryProjectIdentityError('项目身份注册表内容无效。')
  }
  for (const [key, value] of Object.entries(identities as Record<string, unknown>)) {
    const record = value as Partial<StoredProjectIdentity> | null
    if (record === null || typeof record !== 'object' || record.id !== key || typeof record.rootPath !== 'string'
      || !UUID_PATTERN.test(key) || !path.isAbsolute(record.rootPath) || typeof record.directoryIdentity !== 'string') {
      throw new MemoryProjectIdentityError('项目身份注册表记录无效。')
    }
  }
  return parsed as ProjectIdentityRegistry
}

export function writeProjectIdentityRegistry(registry: ProjectIdentityRegistry, home: string = dshHomeDir()): void {
  const filePath = memoryIdentityRegistryPath(home)
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, JSON.stringify(registry, null, 2), { mode: 0o600 })
    renameSync(tempPath, filePath)
  } catch {
    rmSync(tempPath, { force: true })
    throw new MemoryProjectIdentityError('无法保存项目身份注册表。')
  }
}

let identityLockTail: Promise<unknown> = Promise.resolve()

/** 同一进程内的身份创建和注册表改写在锁内串行；标记文件本身用 wx 拒绝覆盖。 */
export async function withProjectIdentityLock<T>(operation: () => Promise<T>): Promise<T> {
  const previous = identityLockTail
  let release = (): void => {}
  identityLockTail = new Promise<void>(resolve => { release = resolve })
  await previous.catch(() => undefined)
  try { return await operation() } finally { release() }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

async function ensureIdentityDirectory(rootPath: string): Promise<string> {
  const directoryPath = path.join(rootPath, IDENTITY_DIRECTORY)
  let info: Awaited<ReturnType<typeof lstat>>
  try { info = await lstat(directoryPath) } catch (error) {
    if (!isMissing(error)) throw new MemoryProjectIdentityError('无法读取项目标记目录。')
    try { await mkdir(directoryPath, { mode: 0o700 }) } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw new MemoryProjectIdentityError('无法创建项目标记目录。')
    }
    info = await lstat(directoryPath)
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new MemoryProjectIdentityError('项目标记目录不能是链接或文件。')
  return directoryPath
}

export async function readProjectIdentityMarker(rootPath: string): Promise<string | undefined> {
  const directoryPath = path.join(rootPath, IDENTITY_DIRECTORY)
  let directoryInfo: Awaited<ReturnType<typeof lstat>>
  try { directoryInfo = await lstat(directoryPath) } catch (error) {
    if (isMissing(error)) return undefined
    throw new MemoryProjectIdentityError('无法读取项目标记目录。')
  }
  if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) throw new MemoryProjectIdentityError('项目标记目录不能是链接或文件。')
  const filePath = path.join(directoryPath, IDENTITY_FILE)
  let fileInfo: Awaited<ReturnType<typeof lstat>>
  try { fileInfo = await lstat(filePath) } catch (error) {
    if (isMissing(error)) return undefined
    throw new MemoryProjectIdentityError('无法读取项目身份标记。')
  }
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) throw new MemoryProjectIdentityError('项目身份标记不能是链接或目录。')
  const realFilePath = await realpath(filePath).catch(() => { throw new MemoryProjectIdentityError('无法确认项目身份标记。') })
  if (normalizeProjectPath(realFilePath) !== normalizeProjectPath(filePath)) throw new MemoryProjectIdentityError('项目身份标记不能指向目录外。')
  if (fileInfo.size > 128) throw new MemoryProjectIdentityError('项目身份标记不是有效的 UUID。')
  const text = await readFile(filePath, 'utf8')
  return normalizeProjectId(text)
}

export async function createProjectIdentityMarker(rootPath: string, id: string): Promise<{ id: string; created: boolean }> {
  const normalizedId = normalizeProjectId(id)
  const directoryPath = await ensureIdentityDirectory(rootPath)
  const filePath = path.join(directoryPath, IDENTITY_FILE)
  try {
    await writeFile(filePath, normalizedId + '\n', { flag: 'wx', mode: 0o600 })
    return { id: normalizedId, created: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new MemoryProjectIdentityError('无法写入项目身份标记。')
  }
  const existing = await readProjectIdentityMarker(rootPath)
  if (existing === undefined) throw new MemoryProjectIdentityError('无法确认已存在的项目身份标记。')
  return { id: existing, created: false }
}

/** 只撤销本次创建且内容未被更换的标记，保留已有的 .dsh 目录和其他文件。 */
export async function undoProjectIdentityMarker(rootPath: string, id: string): Promise<void> {
  if (await readProjectIdentityMarker(rootPath) !== id) throw new MemoryProjectIdentityConflictError('项目标记已被更改，请检查目录关联。')
  await unlink(path.join(rootPath, IDENTITY_DIRECTORY, IDENTITY_FILE))
}

export async function replaceProjectIdentityMarker(rootPath: string, id: string, expectedOldId: string): Promise<void> {
  const normalizedId = normalizeProjectId(id)
  const oldId = await readProjectIdentityMarker(rootPath)
  if (oldId === undefined) throw new MemoryProjectIdentityError('目录没有可替换的项目身份标记。')
  if (oldId !== normalizeProjectId(expectedOldId)) throw new MemoryProjectIdentityConflictError('目录中的项目身份不是要替换的副本。')
  const directoryPath = await ensureIdentityDirectory(rootPath)
  const filePath = path.join(directoryPath, IDENTITY_FILE)
  const tempPath = path.join(directoryPath, `.memory-id-${randomUUID()}.tmp`)
  await writeFile(tempPath, normalizedId + '\n', { flag: 'wx', mode: 0o600 })
  await rename(tempPath, filePath)
}

export async function directoryIdentityForPath(rootPath: string): Promise<string> {
  const info = await stat(rootPath, { bigint: true })
  if (!info.isDirectory()) throw new MemoryProjectPathError(`项目路径不是目录：${rootPath}`)
  return `${info.dev}:${info.ino}`
}

export function findProjectIdentityRecord(registry: ProjectIdentityRegistry, projectKey: string): StoredProjectIdentity | undefined {
  for (const record of Object.values(registry.identities)) {
    if (projectKeyForId(record.id) === projectKey) return record
  }
  return undefined
}
