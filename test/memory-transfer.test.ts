import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryService } from '../src/host/memory/service.ts'
import { memoryDatabasePath, normalizeProjectPath } from '../src/host/memory/project-root.ts'
import {
  duplicateMemoryProject, exportMemoryTransfer, handleMemoryTransferAction, importMemoryTransfer, openMemoryTransferEnvelope,
  previewMemoryTransfer, rebindMemoryProject, sealMemoryTransferPayload,
} from '../src/host/memory/transfer.ts'
import { WORK_HISTORY_TAG } from '../src/shared/memory-contracts.ts'
import type { MemoryTransferPayloadDto } from '../src/shared/memory-transfer.ts'

const tempDirs: string[] = []
afterEach(async () => { await Promise.all(tempDirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true }))) })
async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dsh-tools-transfer-${label}-`))
  tempDirs.push(dir)
  return dir
}

function serviceFor(home: string): MemoryService {
  return new MemoryService({ get: () => undefined } as never, { home: () => home })
}

async function boundProject(service: MemoryService, label: string): Promise<{ id: string; projectKey: string; rootPath: string }> {
  const rootPath = await tempDir(label)
  const id = randomUUID()
  const projectKey = await service.bindProject(id, rootPath)
  return { id, projectKey, rootPath }
}

const PASSWORD = 'correct horse battery staple'

describe('encrypted memory transfer', () => {
  it('round-trips all records, revisions and deletion state beyond the 500-row limit and honors the work-history toggle', async () => {
    const sourceHome = await tempDir('source-home')
    const targetHome = await tempDir('target-home')
    const source = serviceFor(sourceHome)
    const target = serviceFor(targetHome)
    const sourceProject = await boundProject(source, 'source-project')
    const targetRoot = await tempDir('target-project')
    const store = source.getStore(sourceProject.projectKey)
    const first = store.write({ kind: 'fact', title: 'first rule', content: 'old wording', tags: ['rules'] })
    for (let index = 1; index < 505; index++) store.write({ kind: 'note', title: `note ${index}`, content: `body ${index}` })
    store.update(first.id, { revision: 1, content: 'new wording' })
    store.write({ kind: 'note', title: 'work log', content: '- changed code', tags: [WORK_HISTORY_TAG] })
    const deleted = store.write({ kind: 'fact', title: 'deleted rule', content: 'deleted body' })
    store.delete(deleted.id)
    expect(store.count()).toBe(506)

    const exported = await exportMemoryTransfer(source, { action: 'export', projectKeys: [sourceProject.projectKey], includeWorkHistory: true, password: PASSWORD }, 12345)
    expect(exported.recordCount).toBe(507)
    expect(exported.fileName).toBe('dsh-memory-12345.dshmem')
    expect(exported.envelope).not.toContain(sourceProject.rootPath)
    expect(exported.envelope).not.toContain('new wording')
    const payload = await openMemoryTransferEnvelope(exported.envelope, PASSWORD)
    expect(payload.projects[0]!.records).toHaveLength(507)
    const firstRecord = payload.projects[0]!.records.find(record => record.id === first.id)!
    expect(firstRecord.revision).toBe(2)
    expect(firstRecord.revisions).toHaveLength(1)
    expect(firstRecord.revisions[0]!.content).toBe('old wording')
    expect(payload.projects[0]!.records.some(record => record.deletedAt !== undefined)).toBe(true)
    expect(payload.projects[0]!.records.some(record => record.tags.includes(WORK_HISTORY_TAG))).toBe(true)

    const withoutHistory = await exportMemoryTransfer(source, { action: 'export', projectKeys: [sourceProject.projectKey], includeWorkHistory: false, password: PASSWORD }, 12345)
    const withoutHistoryPayload = await openMemoryTransferEnvelope(withoutHistory.envelope, PASSWORD)
    expect(withoutHistoryPayload.includeWorkHistory).toBe(false)
    expect(withoutHistoryPayload.projects[0]!.records.some(record => record.tags.includes(WORK_HISTORY_TAG))).toBe(false)
    expect(withoutHistory.recordCount).toBe(506)

    const preview = await previewMemoryTransfer(target, exported.envelope, PASSWORD)
    expect(preview.projectCount).toBe(1)
    expect(preview.recordCount).toBe(507)
    expect(preview.projects[0]).toMatchObject({ sourceProjectId: sourceProject.id, recordCount: 507, newCount: 507, duplicateCount: 0, conflictCount: 0, existingProject: null })
    const imported = await importMemoryTransfer(target, {
      action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true,
      targets: [{ sourceProjectId: sourceProject.id, mode: 'new', rootPath: targetRoot }],
    })
    expect(imported.results[0]).toMatchObject({ status: 'imported', added: 507, skippedDuplicates: 0, conflicts: 0 })
    const importedKey = imported.results[0]!.targetProjectKey!
    const importedStore = target.getStore(importedKey)
    expect(importedStore.listTransferRecords(true)).toEqual(payload.projects[0]!.records)
    expect(importedStore.count()).toBe(506)
    expect(importedStore.previousRevision(first.id, 1)?.content).toBe('old wording')
    expect(importedStore.searchFullText('new wording')[0]?.record.id).toBe(first.id)
    source.close(); target.close()
  })

  it('exports a selected set of projects with fresh salt and IV for every envelope', async () => {
    const source = serviceFor(await tempDir('multi-source-home'))
    const first = await boundProject(source, 'multi-source-a')
    const second = await boundProject(source, 'multi-source-b')
    source.getStore(first.projectKey).write({ kind: 'fact', title: 'A', content: 'alpha secret' })
    source.getStore(second.projectKey).write({ kind: 'fact', title: 'B', content: 'beta secret' })
    const request = { action: 'export' as const, projectKeys: [first.projectKey, second.projectKey], includeWorkHistory: true, password: PASSWORD }
    const firstExport = await exportMemoryTransfer(source, request, 7)
    const secondExport = await exportMemoryTransfer(source, request, 8)
    const firstEnvelope = JSON.parse(firstExport.envelope) as Record<string, any>
    const secondEnvelope = JSON.parse(secondExport.envelope) as Record<string, any>
    expect(firstEnvelope.format).toBe('dsh-tools-memory-transfer')
    expect(firstEnvelope.version).toBe(1)
    expect(firstEnvelope.kdf).toMatchObject({ name: 'scrypt', n: 65536, r: 8, p: 1 })
    expect(firstEnvelope.cipher.name).toBe('aes-256-gcm')
    expect(firstEnvelope.kdf.salt).not.toBe(secondEnvelope.kdf.salt)
    expect(firstEnvelope.cipher.iv).not.toBe(secondEnvelope.cipher.iv)
    const payload = await openMemoryTransferEnvelope(firstExport.envelope, PASSWORD)
    expect(payload.projects.map(project => project.projectId)).toEqual([first.id, second.id])
    expect(firstExport.projectCount).toBe(2)
    const target = serviceFor(await tempDir('multi-target-home'))
    const subset = await importMemoryTransfer(target, { action: 'import', envelope: firstExport.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: first.id, mode: 'new', rootPath: await tempDir('multi-target') }] })
    expect(subset.results).toHaveLength(1)
    expect(subset.results[0]).toMatchObject({ sourceProjectId: first.id, status: 'imported', added: 1 })
    await expect(exportMemoryTransfer(source, { ...request, projectKeys: ['a'.repeat(64)] })).rejects.toThrow('UUID 身份')
    source.close(); target.close()
  })

  it('previews metadata only and reports duplicate and changed records without overwriting them', async () => {
    const source = serviceFor(await tempDir('conflict-source-home'))
    const targetHome = await tempDir('conflict-target-home')
    const target = serviceFor(targetHome)
    const sourceProject = await boundProject(source, 'conflict-source')
    const targetRoot = await tempDir('conflict-target')
    const store = source.getStore(sourceProject.projectKey)
    const record = store.write({ kind: 'fact', title: 'rule', content: 'v1' })
    store.update(record.id, { revision: 1, content: 'v2' })
    const exported = await exportMemoryTransfer(source, { action: 'export', projectKeys: [sourceProject.projectKey], includeWorkHistory: true, password: PASSWORD })
    const targetKey = await target.bindProject(sourceProject.id, targetRoot)
    expect(targetKey).toBe(sourceProject.projectKey)
    await expect(fs.stat(memoryDatabasePath(targetKey, targetHome))).rejects.toMatchObject({ code: 'ENOENT' })

    const firstPreview = await previewMemoryTransfer(target, exported.envelope, PASSWORD)
    expect(firstPreview.projects[0]).toMatchObject({ newCount: 1, duplicateCount: 0, conflictCount: 0 })
    expect(firstPreview.projects[0]!.existingProject).toMatchObject({ projectKey: targetKey, count: 0 })
    expect(firstPreview.projects[0]!.existingProject!.rootPath).toBe(normalizeProjectPath(targetRoot))
    await expect(fs.stat(memoryDatabasePath(targetKey, targetHome))).rejects.toMatchObject({ code: 'ENOENT' })
    const imported = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'existing', projectKey: targetKey }] })
    expect(imported.results[0]).toMatchObject({ status: 'imported', added: 1 })

    const duplicatePreview = await previewMemoryTransfer(target, exported.envelope, PASSWORD)
    expect(duplicatePreview.projects[0]).toMatchObject({ newCount: 0, duplicateCount: 1, conflictCount: 0 })
    expect(duplicatePreview.projects[0]!.duplicateSamples[0]!.id).toBe(record.id)
    const repeated = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'existing', projectKey: targetKey }] })
    expect(repeated.results[0]).toMatchObject({ status: 'unchanged', added: 0, skippedDuplicates: 1, conflicts: 0 })

    const targetStore = target.getStore(targetKey)
    targetStore.update(record.id, { revision: 2, content: 'locally changed' })
    const conflictPreview = await previewMemoryTransfer(target, exported.envelope, PASSWORD)
    expect(conflictPreview.projects[0]).toMatchObject({ newCount: 0, duplicateCount: 0, conflictCount: 1 })
    expect(conflictPreview.projects[0]!.conflictSamples[0]!.id).toBe(record.id)
    const conflicted = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'existing', projectKey: targetKey }] })
    expect(conflicted.results[0]).toMatchObject({ status: 'conflict', added: 0, conflicts: 1 })
    expect(targetStore.get(record.id)?.content).toBe('locally changed')
    source.close(); target.close()
  })

  it('rejects a wrong password and tampered or malformed envelopes before writing', async () => {
    const source = serviceFor(await tempDir('crypto-source-home'))
    const target = serviceFor(await tempDir('crypto-target-home'))
    const sourceProject = await boundProject(source, 'crypto-source')
    source.getStore(sourceProject.projectKey).write({ kind: 'note', title: 'secret', content: 'do not leak' })
    const exported = await exportMemoryTransfer(source, { action: 'export', projectKeys: [sourceProject.projectKey], includeWorkHistory: true, password: PASSWORD })
    await expect(previewMemoryTransfer(target, exported.envelope, 'wrong password')).rejects.toThrow('密码不正确')
    const parsed = JSON.parse(exported.envelope) as Record<string, any>
    parsed.data = parsed.data.slice(0, 10) + (parsed.data[10] === 'A' ? 'B' : 'A') + parsed.data.slice(11)
    await expect(previewMemoryTransfer(target, JSON.stringify(parsed), PASSWORD)).rejects.toThrow('密码不正确')
    const changedKdf = JSON.parse(exported.envelope) as Record<string, any>
    changedKdf.kdf.n = 2
    await expect(previewMemoryTransfer(target, JSON.stringify(changedKdf), PASSWORD)).rejects.toThrow('格式无效')
    await expect(importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: 'wrong password', confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'new', rootPath: await tempDir('crypto-target') }] })).rejects.toThrow('密码不正确')
    expect(target.listProjects()).toEqual([])
    source.close(); target.close()
  })

  it('requires explicit local mapping and never trusts a path from the backup', async () => {
    const source = serviceFor(await tempDir('mapping-source-home'))
    const target = serviceFor(await tempDir('mapping-target-home'))
    const sourceProject = await boundProject(source, 'mapping-source')
    source.getStore(sourceProject.projectKey).write({ kind: 'fact', title: 'mapped', content: 'body' })
    const exported = await exportMemoryTransfer(source, { action: 'export', projectKeys: [sourceProject.projectKey], includeWorkHistory: true, password: PASSWORD })
    const payload = await openMemoryTransferEnvelope(exported.envelope, PASSWORD)
    expect(JSON.stringify(payload)).not.toContain(sourceProject.rootPath)

    const trap = await tempDir('trap-target')
    await fs.mkdir(path.join(trap, '.dsh'), { recursive: true })
    await fs.writeFile(path.join(trap, '.dsh', 'memory-id'), randomUUID() + '\n')
    const trapMarker = await fs.readFile(path.join(trap, '.dsh', 'memory-id'), 'utf8')
    const failed = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'bind', rootPath: trap }] })
    expect(failed.results[0]).toMatchObject({ status: 'failed' })
    expect(failed.results[0]!.error).toContain('不同的项目身份')
    expect(await fs.readFile(path.join(trap, '.dsh', 'memory-id'), 'utf8')).toBe(trapMarker)
    expect(target.listProjects()).toEqual([])

    const clean = await tempDir('clean-target')
    const bound = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'bind', rootPath: clean }] })
    expect(bound.results[0]).toMatchObject({ status: 'imported', added: 1 })
    expect(await fs.readFile(path.join(clean, '.dsh', 'memory-id'), 'utf8')).toBe(sourceProject.id + '\n')
    expect(target.projectIdentity(bound.results[0]!.targetProjectKey!)?.id).toBe(sourceProject.id)
    await expect(importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [] })).rejects.toThrow('请选择要导入的项目')
    const wrongExisting = await importMemoryTransfer(target, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: sourceProject.id, mode: 'existing', projectKey: 'a'.repeat(64) }] })
    expect(wrongExisting.results[0]).toMatchObject({ status: 'failed' })
    source.close(); target.close()
  })

  it('restores the original binding and removes only newly written markers after a storage error', async () => {
    const service = serviceFor(await tempDir('rollback-home'))
    const source = await boundProject(service, 'original')
    const store = service.getStore(source.projectKey)
    store.write({ kind: 'note', title: 'before', content: 'saved' })
    const exported = await exportMemoryTransfer(service, { action: 'export', projectKeys: [source.projectKey], includeWorkHistory: true, password: PASSWORD })
    const rootPath = await tempDir('rollback-target')
    vi.spyOn(store, 'importTransferRecords').mockImplementationOnce(() => { throw new Error('disk full') })
    const result = await importMemoryTransfer(service, { action: 'import', envelope: exported.envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: source.id, mode: 'bind', rootPath }] })
    expect(result.results[0]).toMatchObject({ status: 'failed', error: 'disk full' })
    expect(service.projectIdentity(source.projectKey)?.rootPath).toBe(normalizeProjectPath(source.rootPath))
    await expect(fs.stat(path.join(rootPath, '.dsh', 'memory-id'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(store.count()).toBe(1)
    service.close()
  })

  it('accepts an encrypted backup larger than one MiB through both management actions', async () => {
    const service = serviceFor(await tempDir('large-home'))
    const rootPath = await tempDir('large-target')
    const projectId = randomUUID()
    const record = { id: 'item', kind: 'note' as const, title: 'title', summary: '', content: 'x'.repeat(800000), tags: [], createdAt: 1, updatedAt: 1, status: 'active' as const, reason: '', revision: 1, revisions: [] }
    const envelope = await sealMemoryTransferPayload({ version: 1, exportedAt: 1, includeWorkHistory: true, projects: [{ projectId, records: [record] }] }, PASSWORD)
    expect(envelope.length).toBeGreaterThan(1024 * 1024)
    await expect(handleMemoryTransferAction(service, { action: 'preview', envelope, password: PASSWORD })).resolves.toMatchObject({ recordCount: 1 })
    await expect(handleMemoryTransferAction(service, { action: 'import', envelope, password: PASSWORD, confirmed: true, targets: [{ sourceProjectId: projectId, mode: 'bind', rootPath }] })).resolves.toMatchObject({ added: 1 })
    service.close()
  })

  it('supports explicit re-link and a duplicate copy with a fresh identity', async () => {
    const service = serviceFor(await tempDir('duplicate-home'))
    const sourceProject = await boundProject(service, 'duplicate-source')
    const store = service.getStore(sourceProject.projectKey)
    const record = store.write({ kind: 'fact', title: 'copy me', content: 'original body' })
    store.update(record.id, { revision: 1, content: 'original body v2' })
    const duplicateRoot = await tempDir('duplicate-target')
    const duplicate = await duplicateMemoryProject(service, { action: 'duplicate', sourceProjectKey: sourceProject.projectKey, targetRootPath: duplicateRoot })
    expect(duplicate.projectId).not.toBe(sourceProject.id)
    expect(duplicate.recordCount).toBe(1)
    expect(duplicate.revisionCount).toBe(1)
    expect(service.projectIdentity(duplicate.projectKey)?.id).toBe(duplicate.projectId)
    expect(service.getStore(duplicate.projectKey).listTransferRecords(true)).toEqual(store.listTransferRecords(true))

    const both = await exportMemoryTransfer(service, { action: 'export', projectKeys: [sourceProject.projectKey, duplicate.projectKey], includeWorkHistory: true, password: PASSWORD })
    const preview = await previewMemoryTransfer(service, both.envelope, PASSWORD)
    expect(preview.projects.map(p => p.duplicateCount)).toEqual([1, 1])
    expect(preview.projects[0]?.projectName).toBe(path.basename(normalizeProjectPath(sourceProject.rootPath)))

    const movedRoot = await tempDir('relinked-root')
    const rebound = await rebindMemoryProject(service, { action: 'rebind', projectId: sourceProject.id, rootPath: movedRoot })
    expect(rebound.projectKey).toBe(sourceProject.projectKey)
    expect(service.projectIdentity(sourceProject.projectKey)?.rootPath).toBe(normalizeProjectPath(movedRoot))
    service.close()
  })

  it('does not accept a plaintext payload with unknown fields or a wrong include-history claim', async () => {
    const payload: MemoryTransferPayloadDto = { version: 1, exportedAt: 1, includeWorkHistory: false, projects: [{ projectId: randomUUID(), records: [{ id: 'r', kind: 'note', title: 't', summary: '', content: 'c', tags: [WORK_HISTORY_TAG], createdAt: 1, updatedAt: 1, status: 'active', reason: '', revision: 1, revisions: [] }] }] }
    const envelope = await sealMemoryTransferPayload(payload, PASSWORD)
    await expect(openMemoryTransferEnvelope(envelope, PASSWORD)).rejects.toThrow('未包含工作历史')
    const extra = { ...payload, includeWorkHistory: true, projects: [{ ...payload.projects[0], sourceRootPath: 'C:\\secret' }] }
    const extraEnvelope = await sealMemoryTransferPayload(extra as never, PASSWORD)
    await expect(openMemoryTransferEnvelope(extraEnvelope, PASSWORD)).rejects.toThrow('未知字段')
  })
})
