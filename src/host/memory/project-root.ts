import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { dshHomeDir } from '../home.ts'

export class MemoryProjectRootError extends Error {
  constructor(message: string) { super(message); this.name = 'MemoryProjectRootError' }
}

export interface NormalizedProjectRoot {
  readonly canonicalPath: string
  readonly projectKey: string
}

/** Windows paths compare case-insensitively; all platforms use the same normalized separators. */
export function normalizeProjectPath(input: string): string {
  let normalized = path.normalize(input)
  while (normalized.length > 1 && (normalized.endsWith(path.sep) || normalized.endsWith('/'))) {
    normalized = normalized.slice(0, -1)
  }
  if (process.platform === 'win32') normalized = normalized.toLowerCase()
  return normalized.normalize('NFC')
}

export async function normalizeProjectRoot(candidate: string): Promise<NormalizedProjectRoot> {
  if (typeof candidate !== 'string' || candidate.trim() === '') throw new MemoryProjectRootError('项目记忆需要可靠的项目根路径。')
  if (!path.isAbsolute(candidate)) throw new MemoryProjectRootError(`项目记忆需要绝对形式的项目根路径：${candidate}`)
  const absolute = path.resolve(candidate)
  let canonical: string
  try {
    canonical = await realpath(absolute)
  } catch {
    throw new MemoryProjectRootError(`项目记忆无法确认项目根是否存在：${candidate}`)
  }
  let info: Awaited<ReturnType<typeof stat>>
  try { info = await stat(canonical) } catch { throw new MemoryProjectRootError(`项目记忆无法读取项目根：${candidate}`) }
  if (!info.isDirectory()) throw new MemoryProjectRootError(`项目记忆的项目根不是目录：${candidate}`)
  const canonicalPath = normalizeProjectPath(canonical)
  return { canonicalPath, projectKey: createHash('sha256').update(canonicalPath, 'utf8').digest('hex') }
}

export function memoryStorageDir(home: string = dshHomeDir()): string {
  return path.join(home, 'storages', 'dsh-tools-memory')
}

export function memoryDatabasePath(projectKey: string, home: string = dshHomeDir()): string {
  if (!/^[0-9a-f]{64}$/.test(projectKey)) throw new MemoryProjectRootError('项目记忆的项目键无效。')
  return path.join(memoryStorageDir(home), `${projectKey}.sqlite`)
}

export function memoryProposalPath(home: string = dshHomeDir()): string {
  return path.join(memoryStorageDir(home), 'proposals.json')
}

export function memoryProjectMetadataDir(home: string = dshHomeDir()): string {
  return path.join(memoryStorageDir(home), 'projects')
}

export function memoryProjectMetadataPath(projectKey: string, home: string = dshHomeDir()): string {
  if (!/^[0-9a-f]{64}$/.test(projectKey)) throw new MemoryProjectRootError('项目记忆的项目键无效。')
  return path.join(memoryProjectMetadataDir(home), `${projectKey}.json`)
}
