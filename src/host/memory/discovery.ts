import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { directoryIdentityForPath } from './identity.ts'
import { normalizeProjectPath, normalizeProjectRoot } from './project-root.ts'

export const MEMORY_MAINTENANCE_DISCOVERY_KIND = 'project-discovery'
export const MEMORY_DISCOVERY_MAX_CANDIDATES = 64
export const MEMORY_DISCOVERY_MAX_ENTRY_NAMES = 32
export const MEMORY_DISCOVERY_MAX_ENTRY_NAME_LENGTH = 80

/** 不进入候选枚举的目录名（大小写不敏感）；除了明确列出的系统与依赖目录，隐藏目录仍是普通候选。 */
export const MEMORY_DISCOVERY_SKIPPED_DIRECTORY_NAMES = [
  '.dsh', '.git', '.hg', '.svn', 'node_modules', '.pnpm-store', '__pycache__', '.venv', 'venv',
] as const

export type MemoryDiscoveryEntryType = 'file' | 'directory' | 'symlink' | 'other'

export interface MemoryDiscoveryEntryName {
  readonly name: string
  readonly type: MemoryDiscoveryEntryType
}

export interface MemoryDiscoveryEvidence {
  readonly summary: string
  readonly topLevelEntryCount: number
  readonly fileCount: number
  readonly directoryCount: number
  readonly symlinkCount: number
  readonly otherCount: number
  readonly hasGitMetadata: boolean
  readonly entryNamesTruncated: boolean
}

export interface DirectSubdirectoryCandidate {
  readonly name: string
  readonly directoryIdentity: string
  readonly entryNames: readonly MemoryDiscoveryEntryName[]
  readonly evidence: MemoryDiscoveryEvidence
  readonly fingerprint: string
}

interface DiscoveryTaskPayload {
  readonly candidateId: string
  readonly name: string
  readonly fingerprint: string
}

export function discoveryPayloadOf(value: unknown): DiscoveryTaskPayload | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.candidateId !== 'string' || typeof record.name !== 'string' || typeof record.fingerprint !== 'string') return undefined
  return { candidateId: record.candidateId, name: record.name, fingerprint: record.fingerprint }
}

export interface MemoryDiscoveryOptions {
  readonly maxCandidates?: number
  readonly maxEntryNames?: number
  readonly maxEntryNameLength?: number
  readonly extraSkippedDirectoryNames?: readonly string[]
}

function compareNames(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function validLimit(value: number | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label}必须是大于等于 0 的整数。`)
  return value
}

function skippedNameSet(extra: readonly string[] = []): Set<string> {
  return new Set([...MEMORY_DISCOVERY_SKIPPED_DIRECTORY_NAMES, ...extra].map(name => name.toLowerCase()))
}

export function isSkippedMemoryDiscoveryDirectory(name: string, extra: readonly string[] = []): boolean {
  return skippedNameSet(extra).has(name.toLowerCase())
}

function entryType(dirent: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): MemoryDiscoveryEntryType {
  if (dirent.isSymbolicLink()) return 'symlink'
  if (dirent.isDirectory()) return 'directory'
  if (dirent.isFile()) return 'file'
  return 'other'
}

function clipEntryName(name: string, maxLength: number): string {
  const characters = Array.from(name)
  return characters.length <= maxLength ? name : characters.slice(0, maxLength).join('')
}

function discoveryFingerprint(name: string, directoryIdentity: string, entries: readonly MemoryDiscoveryEntryName[]): string {
  const material = JSON.stringify([1, name, directoryIdentity, entries.map(entry => [entry.name, entry.type])])
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

function evidenceSummary(evidence: Omit<MemoryDiscoveryEvidence, 'summary'>): string {
  const git = evidence.hasGitMetadata ? '，含 Git 元数据' : ''
  return `顶层条目 ${evidence.topLevelEntryCount}：文件 ${evidence.fileCount}，目录 ${evidence.directoryCount}，符号链接 ${evidence.symlinkCount}，其他 ${evidence.otherCount}${git}`
}

async function readCandidate(rootPath: string, name: string, maxEntryNames: number, maxEntryNameLength: number): Promise<DirectSubdirectoryCandidate | undefined> {
  const candidatePath = path.join(rootPath, name)
  let info: Awaited<ReturnType<typeof lstat>>
  try { info = await lstat(candidatePath) } catch { return undefined }
  if (info.isSymbolicLink() || !info.isDirectory()) return undefined
  let real: string
  try { real = await realpath(candidatePath) } catch { return undefined }
  if (normalizeProjectPath(real) !== normalizeProjectPath(candidatePath)) return undefined
  let dirents: Dirent[]
  try { dirents = await readdir(candidatePath, { withFileTypes: true }) } catch { return undefined }
  const entries: MemoryDiscoveryEntryName[] = dirents.map(dirent => ({ name: dirent.name, type: entryType(dirent) })).sort((left, right) => compareNames(left.name, right.name))
  const shown = entries.slice(0, maxEntryNames).map(entry => ({ name: clipEntryName(entry.name, maxEntryNameLength), type: entry.type }))
  let directoryIdentity: string
  try { directoryIdentity = await directoryIdentityForPath(real) } catch { return undefined }
  const counts = { fileCount: 0, directoryCount: 0, symlinkCount: 0, otherCount: 0 }
  for (const entry of entries) {
    if (entry.type === 'file') counts.fileCount += 1
    else if (entry.type === 'directory') counts.directoryCount += 1
    else if (entry.type === 'symlink') counts.symlinkCount += 1
    else counts.otherCount += 1
  }
  const truncated = shown.length < entries.length || shown.some((entry, index) => entry.name !== entries[index]!.name)
  const evidence = {
    topLevelEntryCount: entries.length,
    ...counts,
    hasGitMetadata: entries.some(entry => entry.name.toLowerCase() === '.git'),
    entryNamesTruncated: truncated,
  }
  return {
    name,
    directoryIdentity,
    entryNames: shown,
    evidence: { summary: evidenceSummary(evidence), ...evidence },
    fingerprint: discoveryFingerprint(name, directoryIdentity, entries),
  }
}

/** 枚举一个项目根的直接子目录候选；只读取条目名和类型，不读文件内容，不递归。 */
export async function discoverDirectSubdirectoryCandidates(rootPath: string, options: MemoryDiscoveryOptions = {}): Promise<readonly DirectSubdirectoryCandidate[]> {
  const maxCandidates = validLimit(options.maxCandidates, MEMORY_DISCOVERY_MAX_CANDIDATES, 'maxCandidates')
  const maxEntryNames = validLimit(options.maxEntryNames, MEMORY_DISCOVERY_MAX_ENTRY_NAMES, 'maxEntryNames')
  const maxEntryNameLength = validLimit(options.maxEntryNameLength, MEMORY_DISCOVERY_MAX_ENTRY_NAME_LENGTH, 'maxEntryNameLength')
  const skipped = skippedNameSet(options.extraSkippedDirectoryNames)
  const { canonicalPath } = await normalizeProjectRoot(rootPath)
  const dirents = await readdir(canonicalPath, { withFileTypes: true })
  const candidateNames = dirents
    .filter(dirent => dirent.isDirectory() && !dirent.isSymbolicLink() && !skipped.has(dirent.name.toLowerCase()))
    .map(dirent => dirent.name)
    .sort(compareNames)
  const candidates: DirectSubdirectoryCandidate[] = []
  for (const name of candidateNames) {
    if (candidates.length >= maxCandidates) break
    const candidate = await readCandidate(canonicalPath, name, maxEntryNames, maxEntryNameLength)
    if (candidate !== undefined) candidates.push(candidate)
  }
  return candidates
}

/**
 * 从一条文件触达路径取项目根下第一段目录名；只做词法判断，不访问文件系统。
 * 调用方应先把路径按实际执行目录解析并核对 realpath；这里拒绝带 .. 的输入、根外路径，
 * 以及直接位于根下的文件（没有子目录段）和明确跳过的目录名。
 */
export function candidateNameFromTouchedPath(rootPath: string, touchedPath: string, cwd: string = rootPath): string | undefined {
  if (touchedPath === '' || touchedPath.includes('\0')) return undefined
  if (touchedPath.split(/[\\/]+/).includes('..')) return undefined
  const root = path.resolve(rootPath)
  const target = path.isAbsolute(touchedPath) ? path.resolve(touchedPath) : path.resolve(cwd, touchedPath)
  const relative = path.relative(root, target)
  if (relative === '' || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return undefined
  const segments = relative.split(path.sep).filter(segment => segment !== '')
  if (segments.length < 2) return undefined
  const first = segments[0]!
  if (isSkippedMemoryDiscoveryDirectory(first)) return undefined
  return first
}
