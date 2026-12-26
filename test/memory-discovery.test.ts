import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { directoryIdentityForPath } from '../src/host/memory/identity.ts'
import {
  candidateNameFromTouchedPath,
  discoverDirectSubdirectoryCandidates,
  isSkippedMemoryDiscoveryDirectory,
  MEMORY_DISCOVERY_MAX_CANDIDATES,
  MEMORY_DISCOVERY_MAX_ENTRY_NAME_LENGTH,
  MEMORY_DISCOVERY_MAX_ENTRY_NAMES,
} from '../src/host/memory/discovery.ts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-memory-discovery-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

describe('memory direct subdirectory discovery', () => {
  it('enumerates direct subdirectories without Git, sorted by name, and limits entries to one level', async () => {
    const root = await tempDir('root')
    await fs.mkdir(path.join(root, 'beta', 'nested'), { recursive: true })
    await fs.mkdir(path.join(root, 'alpha', 'src'), { recursive: true })
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    await fs.mkdir(path.join(root, '.dsh'), { recursive: true })
    await fs.mkdir(path.join(root, '.hidden-notes'), { recursive: true })
    await fs.writeFile(path.join(root, 'README.md'), 'root file')
    await fs.writeFile(path.join(root, 'alpha', 'README.md'), 'alpha readme')
    await fs.writeFile(path.join(root, 'alpha', '.env'), 'alpha env')
    await fs.mkdir(path.join(root, 'beta', '.git'), { recursive: true })

    const result = await discoverDirectSubdirectoryCandidates(root)
    expect(result.map(candidate => candidate.name)).toEqual(['.hidden-notes', 'alpha', 'beta'])
    expect(result.some(candidate => candidate.name === 'nested' || candidate.name === 'pkg')).toBe(false)

    const alpha = result.find(candidate => candidate.name === 'alpha')!
    expect(alpha.entryNames).toEqual([
      { name: '.env', type: 'file' },
      { name: 'README.md', type: 'file' },
      { name: 'src', type: 'directory' },
    ])
    expect(alpha.evidence).toMatchObject({
      topLevelEntryCount: 3,
      fileCount: 2,
      directoryCount: 1,
      symlinkCount: 0,
      otherCount: 0,
      hasGitMetadata: false,
      entryNamesTruncated: false,
    })
    expect(alpha.evidence.summary).toContain('顶层条目 3')
    expect(alpha.directoryIdentity).toBe(await directoryIdentityForPath(await fs.realpath(path.join(root, 'alpha'))))
    expect(alpha.fingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(result.find(candidate => candidate.name === 'beta')!.evidence.hasGitMetadata).toBe(true)

    const again = await discoverDirectSubdirectoryCandidates(root)
    expect(again).toEqual(result)
  })

  it('skips system and dependency directories but leaves ordinary hidden directories as candidates', async () => {
    const root = await tempDir('skip')
    for (const name of ['.dsh', '.git', '.hg', '.svn', 'node_modules', '.pnpm-store', '__pycache__', '.venv', 'venv', 'NODE_MODULES']) {
      await fs.mkdir(path.join(root, name), { recursive: true })
    }
    await fs.mkdir(path.join(root, '.notes'))
    await fs.mkdir(path.join(root, 'plain'))
    await fs.mkdir(path.join(root, 'vendor'))
    await fs.writeFile(path.join(root, 'file.txt'), 'not a directory')

    const result = await discoverDirectSubdirectoryCandidates(root)
    expect(result.map(candidate => candidate.name)).toEqual(['.notes', 'plain', 'vendor'])
    expect(isSkippedMemoryDiscoveryDirectory('node_modules')).toBe(true)
    expect(isSkippedMemoryDiscoveryDirectory('.notes')).toBe(false)

    const withExtra = await discoverDirectSubdirectoryCandidates(root, { extraSkippedDirectoryNames: ['VENDOR'] })
    expect(withExtra.map(candidate => candidate.name)).toEqual(['.notes', 'plain'])
  })

  it('skips symlinks and junctions to inside or outside directories', async () => {
    const root = await tempDir('links')
    const outside = await tempDir('outside')
    await fs.mkdir(path.join(root, 'real'))
    let linked = false
    try {
      await fs.symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
      await fs.symlink(path.join(root, 'real'), path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
      linked = true
    } catch { /* Windows may forbid symlink creation without privileges. */ }

    const result = await discoverDirectSubdirectoryCandidates(root)
    expect(result.map(candidate => candidate.name)).toEqual(['real'])
    if (linked) expect(result.map(candidate => candidate.name)).not.toContain('escape')
  })

  it('limits candidate count, entry count and entry name length', async () => {
    const root = await tempDir('limits')
    await fs.mkdir(path.join(root, 'alpha'))
    await fs.mkdir(path.join(root, 'beta'))
    await fs.mkdir(path.join(root, 'gamma'))
    for (const name of ['delta.txt', 'alpha.txt', 'charlie.txt', 'bravo.txt']) {
      await fs.writeFile(path.join(root, 'alpha', name), name)
    }

    const limited = await discoverDirectSubdirectoryCandidates(root, { maxCandidates: 2, maxEntryNames: 2, maxEntryNameLength: 4 })
    expect(limited.map(candidate => candidate.name)).toEqual(['alpha', 'beta'])
    const alpha = limited.find(candidate => candidate.name === 'alpha')!
    expect(alpha.entryNames.map(entry => entry.name)).toEqual(['alph', 'brav'])
    expect(alpha.entryNames.every(entry => Array.from(entry.name).length <= 4)).toBe(true)
    expect(alpha.evidence.topLevelEntryCount).toBe(4)
    expect(alpha.evidence.fileCount).toBe(4)
    expect(alpha.evidence.entryNamesTruncated).toBe(true)

    expect(await discoverDirectSubdirectoryCandidates(root, { maxCandidates: 0 })).toEqual([])
    expect((await discoverDirectSubdirectoryCandidates(root, { maxEntryNames: 0 }))[0]).toMatchObject({ entryNames: [], evidence: { entryNamesTruncated: true } })
    await expect(discoverDirectSubdirectoryCandidates(root, { maxCandidates: -1 })).rejects.toThrow('maxCandidates')
    expect(MEMORY_DISCOVERY_MAX_CANDIDATES).toBeGreaterThan(MEMORY_DISCOVERY_MAX_ENTRY_NAMES)
    expect(MEMORY_DISCOVERY_MAX_ENTRY_NAME_LENGTH).toBeGreaterThan(0)
  })

  it('changes fingerprint when the visible top-level entry list changes and stays stable otherwise', async () => {
    const root = await tempDir('fingerprint')
    await fs.mkdir(path.join(root, 'alpha'))
    await fs.writeFile(path.join(root, 'alpha', 'a.txt'), 'one')

    const first = (await discoverDirectSubdirectoryCandidates(root))[0]!
    const same = (await discoverDirectSubdirectoryCandidates(root))[0]!
    expect(same.fingerprint).toBe(first.fingerprint)

    await fs.writeFile(path.join(root, 'alpha', 'a.txt'), 'changed contents only')
    expect((await discoverDirectSubdirectoryCandidates(root))[0]!.fingerprint).toBe(first.fingerprint)

    await fs.writeFile(path.join(root, 'alpha', 'b.txt'), 'new entry')
    const added = (await discoverDirectSubdirectoryCandidates(root))[0]!
    expect(added.fingerprint).not.toBe(first.fingerprint)

    await fs.rename(path.join(root, 'alpha', 'a.txt'), path.join(root, 'alpha', 'c.txt'))
    expect((await discoverDirectSubdirectoryCandidates(root))[0]!.fingerprint).not.toBe(added.fingerprint)

    await fs.rename(path.join(root, 'alpha'), path.join(root, 'omega'))
    const renamedDirectory = (await discoverDirectSubdirectoryCandidates(root))[0]!
    expect(renamedDirectory.name).toBe('omega')
    expect(renamedDirectory.fingerprint).not.toBe(first.fingerprint)
  })

  it('maps a touched file path to its first directory segment under the root', async () => {
    const root = await tempDir('touch')
    await fs.mkdir(path.join(root, 'alpha', 'src'), { recursive: true })
    await fs.writeFile(path.join(root, 'alpha', 'src', 'file.ts'), 'x')
    await fs.writeFile(path.join(root, 'README.md'), 'x')

    expect(candidateNameFromTouchedPath(root, path.join(root, 'alpha', 'src', 'file.ts'))).toBe('alpha')
    expect(candidateNameFromTouchedPath(root, path.join('alpha', 'src', 'file.ts'))).toBe('alpha')
    expect(candidateNameFromTouchedPath(root, 'file.ts', path.join(root, 'alpha'))).toBe('alpha')
    expect(candidateNameFromTouchedPath(root, '.notes/file.txt')).toBe('.notes')
    expect(candidateNameFromTouchedPath(root, 'node_modules/pkg/a.js')).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, '..')).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, '../outside.ts')).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, path.join(root, '..', 'outside.ts'))).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, 'alpha/../beta/file.ts')).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, path.join(root, 'README.md'))).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, root)).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, '')).toBeUndefined()
    expect(candidateNameFromTouchedPath(root, 'bad' + String.fromCharCode(0) + '/x.ts')).toBeUndefined()
    if (process.platform === 'win32') expect(candidateNameFromTouchedPath(root, 'D:\\other\\file.ts')).toBeUndefined()
  })

  it('skips a candidate whose top-level listing is unreadable when the platform enforces permissions', async () => {
    if (process.platform === 'win32') return
    const root = await tempDir('unreadable')
    const locked = path.join(root, 'locked')
    await fs.mkdir(locked)
    await fs.writeFile(path.join(locked, 'file.txt'), 'x')
    await fs.chmod(locked, 0o000)
    try {
      let readable = true
      try { await fs.readdir(locked) } catch { readable = false }
      if (!readable) expect((await discoverDirectSubdirectoryCandidates(root)).map(c => c.name)).not.toContain('locked')
    } finally { await fs.chmod(locked, 0o700) }
  })
})
