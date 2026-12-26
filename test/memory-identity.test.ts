import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { projectKeyForId } from '../src/host/memory/identity.ts'
import { MemoryService } from '../src/host/memory/service.ts'
import { normalizeProjectPath } from '../src/host/memory/project-root.ts'

const tempDirs: string[] = []
const previousHome = process.env.DSH_HOME
const services: MemoryService[] = []

afterEach(async () => {
  for (const service of services.splice(0)) service.close()
  process.env.DSH_HOME = previousHome
  await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })))
})

async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-tools-identity-' + label + '-'))
  tempDirs.push(dir)
  return dir
}

function workingDirectoryContext() {
  return { get: (name: string) => name === 'workingDirectory' ? { get: (session: { header?: { cwd?: string } }) => session?.header?.cwd } : undefined } as never
}

function newService(): MemoryService {
  const service = new MemoryService(workingDirectoryContext())
  services.push(service)
  return service
}

function agentAt(cwd: string, id = 'session-' + path.basename(cwd)) {
  return { id, session: { id, header: { cwd } } }
}

describe('memory project identity', () => {
  it('keeps findContext read-only and creates a UUID marker on first write', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const service = newService()
    const agent = agentAt(root)

    expect(await service.findContext(agent)).toBeUndefined()
    await expect(service.contextFor(agent)).rejects.toThrow('项目记忆')
    await expect(fs.stat(path.join(root, '.dsh'))).rejects.toThrow()
    expect(await service.accessibleProjects(agent)).toEqual([])

    const record = await service.write(agent, { kind: 'note', title: 'First', content: 'created here' })
    const marker = (await fs.readFile(path.join(root, '.dsh', 'memory-id'), 'utf8')).trim()
    expect(marker).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(record.projectKey).toBe(projectKeyForId(marker)!)
    const context = await service.contextFor(agent)
    expect(context).toMatchObject({ id: marker, project: '.', projectKey: record.projectKey })
    expect(context.canonicalPath).toBe(normalizeProjectPath(await fs.realpath(root)))
    expect(service.projectIdentity(record.projectKey)).toEqual({ id: marker, rootPath: context.canonicalPath })
    expect(await service.accessibleProjects(agent)).toEqual([{ project: '.', count: 1 }])
    expect((await service.listProjects()).find(item => item.projectKey === record.projectKey)).toMatchObject({ projectId: marker, count: 1 })
  })

  it('ensureProjectContext creates a root identity for explicit registration without writing a memory record', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const service = newService()
    const agent = agentAt(root)
    expect(await service.findContext(agent)).toBeUndefined()
    const context = await service.ensureProjectContext(agent)
    expect(context.project).toBe('.')
    expect((await fs.readFile(path.join(root, '.dsh', 'memory-id'), 'utf8')).trim()).toBe(context.id)
    expect(await service.list(agent)).toEqual([])
    expect(await service.accessibleProjects(agent)).toEqual([{ project: '.', count: 0 }])
  })

  it('lists registered projects without creating empty databases', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const service = newService()
    const parent = agentAt(root)
    await fs.mkdir(path.join(root, 'child'))
    await service.registerProjects(parent, ['child'])
    expect(await service.accessibleProjects(parent)).toEqual([{ project: '.', count: 0 }, { project: 'child', count: 0 }])
    const summaries = service.listProjects()
    expect(summaries).toHaveLength(2)
    for (const entry of summaries) {
      expect(entry.count).toBe(0)
      expect(service.existingStore(entry.projectKey)).toBeUndefined()
    }
  })

  it('uses the nearest project for ordinary subdirectories without creating another marker', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    await fs.mkdir(path.join(root, 'nested', 'deeper'), { recursive: true })
    const service = newService()
    await service.write(agentAt(root), { kind: 'note', title: 'Root', content: 'root memory' })
    const deep = agentAt(path.join(root, 'nested', 'deeper'))

    const context = await service.contextFor(deep)
    expect(context.project).toBe('.')
    expect(context.canonicalPath).toBe(normalizeProjectPath(await fs.realpath(root)))
    expect((await service.list(deep)).map(record => record.title)).toEqual(['Root'])
    await expect(fs.stat(path.join(root, 'nested', '.dsh'))).rejects.toThrow()
  })

  it('registers explicit child projects and enforces parent, child and sibling boundaries', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    await fs.mkdir(path.join(root, 'sub', 'nested'), { recursive: true })
    await fs.mkdir(path.join(root, 'sibling'), { recursive: true })
    const service = newService()
    const rootAgent = agentAt(root)
    await service.write(rootAgent, { kind: 'note', title: 'Root', content: 'root' })

    expect(await service.validateProjects(rootAgent, ['sub', './sub/', 'sub/nested', 'sub'])).toEqual(['sub', 'sub/nested'])
    await expect(fs.stat(path.join(root, 'sub', '.dsh'))).rejects.toThrow()
    const snapshot = await service.snapshotProjectRegistration(rootAgent, ['sub'])
    expect(snapshot).toMatchObject({ sessionId: rootAgent.session.id, projects: ['sub'] })
    expect(snapshot.targets[0]?.path).toBe(await fs.realpath(path.join(root, 'sub')))
    expect(await service.registerProjects(rootAgent, ['sub'], snapshot)).toEqual(['sub'])
    expect(await service.registerProjects(rootAgent, ['sibling'])).toEqual(['sibling'])
    expect((await fs.readFile(path.join(root, 'sub', '.dsh', 'memory-id'), 'utf8')).trim()).not.toBe('')

    const childContext = await service.contextFor(rootAgent, 'sub')
    expect(childContext.project).toBe('sub')
    expect(childContext.id).not.toBe((await service.contextFor(rootAgent)).id)
    const childAgent = agentAt(path.join(root, 'sub'))
    expect((await service.contextFor(childAgent)).projectKey).toBe(childContext.projectKey)
    await service.write(childAgent, { kind: 'note', title: 'Child', content: 'child' })

    const accessible = await service.accessibleProjects(rootAgent)
    expect(accessible).toEqual([{ project: '.', count: 1 }, { project: 'sibling', count: 0 }, { project: 'sub', count: 1 }])
    expect(await service.accessibleProjects(childAgent)).toEqual([{ project: '.', count: 1 }])
    await expect(service.findContext(childAgent, 'sibling')).rejects.toThrow('没有可访问')
    await expect(service.contextFor(childAgent, 'sibling')).rejects.toThrow('没有可访问')
    await expect(service.contextFor(childAgent, '..')).rejects.toThrow('..')
    await expect(service.contextFor(childAgent, '../sibling')).rejects.toThrow('..')
    await expect(service.list(childAgent, {}, 'sibling')).rejects.toThrow('已登记')
    expect((await service.list(rootAgent, {}, 'sub')).map(record => record.title)).toEqual(['Child'])
    await service.write(rootAgent, { kind: 'note', title: 'From parent', content: 'parent writes child' }, 'sub')
    expect((await service.list(rootAgent, {}, 'sub')).map(record => record.title).sort()).toEqual(['Child', 'From parent'])
    await expect(service.write(childAgent, { kind: 'note', title: 'No', content: 'no' }, 'sibling')).rejects.toThrow('已登记')
  })

  it('keeps local project administration global after tightening agent visibility', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const service = newService()
    const rootAgent = agentAt(root)
    await service.write(rootAgent, { kind: 'note', title: 'Root', content: 'root' })
    await fs.mkdir(path.join(root, 'group', 'child'), { recursive: true })
    const groupAgent = agentAt(path.join(root, 'group'))
    const childAgent = agentAt(path.join(root, 'group', 'child'))
    await service.registerProjects(rootAgent, ['group'])
    await service.registerProjects(groupAgent, ['child'])
    await service.write(childAgent, { kind: 'note', title: 'Child', content: 'child' })

    expect((await service.accessibleProjects(rootAgent)).map(item => item.project)).toEqual(['.', 'group'])
    const summaries = service.listProjects()
    expect(summaries).toHaveLength(3)
    const childSummary = summaries.find(item => item.rootPath !== null && item.rootPath.split(path.sep).join('/').endsWith('/group/child'))
    expect(childSummary).toBeDefined()
    expect(service.getStore(childSummary!.projectKey).count()).toBe(1)
  })

  it('rejects traversal, absolute paths, non-directories and links outside the root during validation', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const outside = await tempDir('outside')
    await fs.mkdir(path.join(root, 'child'), { recursive: true })
    await fs.writeFile(path.join(root, 'file.txt'), 'not a directory')
    const service = newService()
    const rootAgent = agentAt(root)
    await service.write(rootAgent, { kind: 'note', title: 'Root', content: 'root' })

    await expect(service.validateProjects(rootAgent, ['../child'])).rejects.toThrow('..')
    await expect(service.validateProjects(rootAgent, [path.join(root, 'child')])).rejects.toThrow('相对')
    await expect(service.validateProjects(rootAgent, ['C:\\outside'])).rejects.toThrow('相对')
    await expect(service.validateProjects(rootAgent, ['.dsh'])).rejects.toThrow('.dsh')
    await expect(service.validateProjects(rootAgent, ['missing'])).rejects.toThrow('不存在')
    await expect(service.validateProjects(rootAgent, ['file.txt'])).rejects.toThrow('目录')
    expect(await service.validateProjects(rootAgent, ['child', 'child'])).toEqual(['child'])
    await expect(fs.stat(path.join(root, 'child', '.dsh'))).rejects.toThrow()

    let linked = false
    try {
      await fs.symlink(outside, path.join(root, 'escape'), 'junction')
      linked = true
    } catch { /* Windows 无创建 junction 权限的环境只跳过这一条 */ }
    if (linked) await expect(service.validateProjects(rootAgent, ['escape'])).rejects.toThrow('越出')
  })

  it('reidentifies a renamed root and its registered descendants, but never a copied identity', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const parent = await tempDir('parent')
    const root = path.join(parent, 'root')
    await fs.mkdir(path.join(root, 'sub'), { recursive: true })
    const service = newService()
    const rootAgent = agentAt(root)
    await service.write(rootAgent, { kind: 'note', title: 'Root', content: 'root' })
    await service.registerProjects(rootAgent, ['sub'])
    const original = await service.contextFor(rootAgent)

    const moved = path.join(parent, 'root-renamed')
    await fs.rename(root, moved)
    const movedAgent = agentAt(moved)
    expect((await service.contextFor(movedAgent)).projectKey).toBe(original.projectKey)
    expect(service.projectIdentity(original.projectKey)?.rootPath).toBe(normalizeProjectPath(await fs.realpath(moved)))
    expect(await service.accessibleProjects(movedAgent)).toContainEqual({ project: 'sub', count: 0 })
    expect((await service.contextFor(movedAgent, 'sub')).project).toBe('sub')

    const copyParent = await tempDir('copy')
    const copy = path.join(copyParent, 'copy')
    await fs.cp(moved, copy, { recursive: true })
    const copyAgent = agentAt(copy)
    await expect(service.findContext(copyAgent)).rejects.toThrow('重复')
    await expect(service.contextFor(copyAgent)).rejects.toThrow('重复')
    await expect(service.forkProjectIdentity(original.projectKey, moved)).rejects.toThrow('原项目')
    const forked = await service.forkProjectIdentity(original.projectKey, copy)
    expect(forked.projectKey).not.toBe(original.projectKey)
    expect((await service.contextFor(copyAgent)).projectKey).toBe(forked.projectKey)
    expect((await service.contextFor(movedAgent)).projectKey).toBe(original.projectKey)
  })

  it('binds an explicit UUID to a directory and refuses a different marker', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const dir = await tempDir('bound')
    const another = await tempDir('another')
    const service = newService()
    const id = randomUUID()
    const key = await service.bindProject(id, dir)
    expect(key).toBe(projectKeyForId(id))
    expect((await fs.readFile(path.join(dir, '.dsh', 'memory-id'), 'utf8')).trim()).toBe(id)
    expect((await service.contextFor(agentAt(dir))).id).toBe(id)
    await service.write(agentAt(dir), { kind: 'note', title: 'Bound', content: 'bound memory' })
    expect(service.projectIdentity(key)?.id).toBe(id)

    const otherId = randomUUID()
    await service.bindProject(otherId, another)
    await expect(service.bindProject(id, another)).rejects.toThrow('不同')
    await expect(service.bindProject(randomUUID(), path.join(dir, 'missing'))).rejects.toThrow()
  })

  it('discovers renamed direct children without exposing their nested projects from the parent or accepting copies', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const parent = agentAt(root)
    const service = newService()
    const original = path.join(root, 'old')
    await fs.mkdir(path.join(original, 'nested'), { recursive: true })
    await service.registerProjects(parent, ['old/nested', 'old'])
    const child = agentAt(path.join(original, 'nested'))
    const record = await service.write(child, { kind: 'fact', title: 'Child', content: 'child' })
    await fs.cp(original, path.join(root, 'copy'), { recursive: true })
    await fs.rename(original, path.join(root, 'new'))
    expect(await service.accessibleProjects(parent)).toEqual([
      { project: '.', count: 0 }, { project: 'new', count: 0 },
    ])
    await expect(service.get(parent, record.id, 'new/nested')).rejects.toThrow('没有可访问')
    expect(await service.get(agentAt(path.join(root, 'new')), record.id, 'nested')).toEqual(record)
    expect((await service.accessibleProjects(agentAt(path.join(root, 'new')))).map(item => item.project)).toEqual(['.', 'nested'])
    await expect(service.findContext(parent, 'copy')).rejects.toThrow('重复')
    await fs.rename(path.join(root, 'new'), path.join(await tempDir('elsewhere'), 'new'))
    expect(await service.accessibleProjects(parent)).toEqual([{ project: '.', count: 0 }])
  })

  it('uses the same live direct children before and after creating a parent identity or moving a child', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const nested = path.join(root, 'group', 'child')
    await fs.mkdir(nested, { recursive: true })
    const service = newService()
    const parent = agentAt(root)
    const record = await service.write(agentAt(nested), { kind: 'fact', title: 'Child', content: 'child' })
    await expect(service.get(parent, record.id, 'group/child')).rejects.toThrow('没有可访问')
    await expect(fs.stat(path.join(root, '.dsh'))).rejects.toMatchObject({ code: 'ENOENT' })
    await service.registerProjects(parent, ['group'])
    await expect(service.get(parent, record.id, 'group/child')).rejects.toThrow('没有可访问')
    expect(await service.get(agentAt(path.join(root, 'group')), record.id, 'child')).toEqual(record)
    const renamed = path.join(root, 'renamed')
    await fs.rename(nested, renamed)
    expect(await service.get(parent, record.id, 'renamed')).toEqual(record)
    expect((await service.accessibleProjects(parent)).map(p => p.project)).toEqual(['.', 'group', 'renamed'])
    expect(await service.accessibleProjects(agentAt(path.join(root, 'group')))).toEqual([{ project: '.', count: 0 }])
    await fs.unlink(path.join(renamed, '.dsh', 'memory-id'))
    await expect(service.list(agentAt(renamed))).rejects.toThrow('缺失')
  })

  it('serializes concurrent first writes into one identity without losing records', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const service = newService()
    const agents = Array.from({ length: 6 }, (_, index) => agentAt(root, 'concurrent-' + index))
    await Promise.all(agents.map((agent, index) => service.write(agent, { kind: 'note', title: 'Title ' + index, content: 'content ' + index })))
    expect(await fs.readdir(path.join(root, '.dsh'))).toEqual(['memory-id'])
    expect(await service.list(agents[0]!)).toHaveLength(6)
    expect((await service.listProjects()).filter(item => item.projectId !== null)).toHaveLength(1)
  })

  it('does not fall back to a parent when a child has an invalid marker', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    const sub = path.join(root, 'sub')
    await fs.mkdir(path.join(sub, '.dsh'), { recursive: true })
    await fs.writeFile(path.join(sub, '.dsh', 'memory-id'), 'not-a-uuid')
    const service = newService()
    await service.write(agentAt(root), { kind: 'note', title: 'Root', content: 'root' })
    const subAgent = agentAt(sub)
    await expect(service.findContext(subAgent)).rejects.toThrow('UUID')
    await expect(service.contextFor(subAgent)).rejects.toThrow('UUID')
  })

  it('rejects a stale registration snapshot and a swapped candidate list', async () => {
    process.env.DSH_HOME = await tempDir('home')
    const root = await tempDir('root')
    await fs.mkdir(path.join(root, 'sub'), { recursive: true })
    await fs.mkdir(path.join(root, 'other'), { recursive: true })
    const service = newService()
    const rootAgent = agentAt(root)
    await service.write(rootAgent, { kind: 'note', title: 'Root', content: 'root' })
    const snapshot = await service.snapshotProjectRegistration(rootAgent, ['sub'])
    await expect(service.registerProjects(rootAgent, ['other'], snapshot)).rejects.toThrow('候选')
    await expect(service.registerProjects(rootAgent, ['sub'], { ...snapshot, rootPath: snapshot.rootPath + '-stale' })).rejects.toThrow('已切换')
    expect(await service.registerProjects(rootAgent, ['sub'], snapshot)).toEqual(['sub'])
  })
})
