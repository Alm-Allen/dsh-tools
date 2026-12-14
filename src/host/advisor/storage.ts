import fs from 'node:fs/promises'
import path from 'node:path'

const sharedFileOperations = new Map<string, Promise<void>>()

export function serializePathOperation<T>(filePath: string, operation: () => Promise<T>, queue: Map<string, Promise<void>> = sharedFileOperations): Promise<T> {
  const key = path.resolve(filePath)
  const previous = queue.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(operation)
  const settled = next.then(() => undefined, () => undefined)
  queue.set(key, settled)
  void settled.finally(() => { if (queue.get(key) === settled) queue.delete(key) })
  return next
}

let atomicWriteSequence = 0

export async function writeAtomicPrivateFile(filePath: string, content: string, mode = 0o600): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  atomicWriteSequence += 1
  const tempPath = `${filePath}.tmp.${process.pid}.${atomicWriteSequence}`
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', mode })
    await fs.rename(tempPath, filePath)
  } finally {
    await fs.unlink(tempPath).catch(() => undefined)
  }
}
