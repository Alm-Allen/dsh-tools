import { describe, expect, it, vi } from 'vitest'
import {
  MEMORY_TRANSFER_PATH,
  type MemoryTransferPreviewDto, type MemoryTransferPreviewProjectDto,
} from '../src/shared/memory-transfer.ts'
import {
  buildMemoryTransferImportTargets, createMemoryTransferImportDrafts, validateMemoryTransferExport,
} from '../src/client/memory/memory-transfer-model.ts'
import {
  duplicateMemoryProject, exportMemoryTransfer, importMemoryTransfer, previewMemoryTransfer, rebindMemoryProject,
} from '../src/client/memory/management-api.ts'

function previewProject(overrides: Partial<MemoryTransferPreviewProjectDto> = {}): MemoryTransferPreviewProjectDto {
  return {
    sourceProjectId: '11111111-1111-4111-8111-111111111111', recordCount: 3, knowledgeCount: 2, workHistoryCount: 1,
    revisionCount: 4, statusCounts: { active: 2, needs_review: 0, conflicted: 0, superseded: 1 },
    existingProject: null, newCount: 2, duplicateCount: 1, conflictCount: 0,
    conflictSamples: [], duplicateSamples: [], ...overrides,
  }
}

function preview(projects: readonly MemoryTransferPreviewProjectDto[] = [previewProject()]): MemoryTransferPreviewDto {
  return { exportedAt: 1, includeWorkHistory: true, projectCount: projects.length, recordCount: 3, revisionCount: 4, projects }
}

describe('memory transfer export validation', () => {
  it('requires a selected project and matching passphrases in the allowed length', () => {
    expect(validateMemoryTransferExport([], '12345678', '12345678')).toBe('selectProject')
    expect(validateMemoryTransferExport(['k'], 'short', 'short')).toBe('passwordTooShort')
    expect(validateMemoryTransferExport(['k'], 'a'.repeat(1025), 'a'.repeat(1025))).toBe('passwordTooLong')
    expect(validateMemoryTransferExport(['k'], '12345678', '12345679')).toBe('passwordMismatch')
    expect(validateMemoryTransferExport(['k'], '12345678', '12345678')).toBeNull()
  })
})

describe('memory transfer import draft', () => {
  it('defaults an existing bound project to merge, and an orphan or new project to re-link', () => {
    const bound = previewProject({ existingProject: { projectKey: 'k'.repeat(64), rootPath: 'E:\\mem', count: 2 } })
    const orphan = previewProject({ sourceProjectId: '22222222-2222-4222-8222-222222222222', existingProject: { projectKey: 'k2', rootPath: null, count: 2 } })
    const drafts = createMemoryTransferImportDrafts(preview([bound, orphan, previewProject({ sourceProjectId: '33333333-3333-4333-8333-333333333333' })]))
    expect(drafts[bound.sourceProjectId]).toEqual({ selected: true, mode: 'existing', rootPath: '' })
    expect(drafts[orphan.sourceProjectId]).toEqual({ selected: true, mode: 'bind', rootPath: '' })
    expect(drafts['33333333-3333-4333-8333-333333333333']).toEqual({ selected: true, mode: 'bind', rootPath: '' })
  })

  it('builds targets from explicit user choices without carrying a source path', () => {
    const bound = previewProject({ existingProject: { projectKey: 'a'.repeat(64), rootPath: 'E:\\old', count: 2 } })
    const orphan = previewProject({ sourceProjectId: '22222222-2222-4222-8222-222222222222', existingProject: { projectKey: 'b'.repeat(64), rootPath: null, count: 2 } })
    const drafts = createMemoryTransferImportDrafts(preview([bound, orphan]))
    drafts[bound.sourceProjectId] = { ...drafts[bound.sourceProjectId]!, rootPath: ' E:\\should-not-be-used ' }
    drafts[orphan.sourceProjectId] = { selected: true, mode: 'new', rootPath: ' E:\\new-copy ' }
    const built = buildMemoryTransferImportTargets(preview([bound, orphan]), drafts)
    expect(built).toEqual({ ok: true, targets: [
      { sourceProjectId: bound.sourceProjectId, mode: 'existing', projectKey: 'a'.repeat(64) },
      { sourceProjectId: orphan.sourceProjectId, mode: 'new', rootPath: 'E:\\new-copy' },
    ] })
  })

  it('rejects an unselected project set, a missing root path and a missing existing target', () => {
    const project = previewProject()
    expect(buildMemoryTransferImportTargets(preview([project]), { [project.sourceProjectId]: { selected: false, mode: 'bind', rootPath: '' } })).toEqual({ ok: false, error: 'noProjects' })
    expect(buildMemoryTransferImportTargets(preview([project]), { [project.sourceProjectId]: { selected: true, mode: 'bind', rootPath: ' ' } })).toEqual({ ok: false, error: 'rootPathRequired' })
    expect(buildMemoryTransferImportTargets(preview([project]), { [project.sourceProjectId]: { selected: true, mode: 'existing', rootPath: '' } })).toEqual({ ok: false, error: 'existingRequired' })
  })
})

describe('memory transfer API requests', () => {
  it('posts export, preview, import, rebind and duplicate to the shared path with the action', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, value: { results: [], added: 0, skippedDuplicates: 0, conflicts: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await exportMemoryTransfer({ projectKeys: ['a'], includeWorkHistory: false, password: '12345678' })
      await previewMemoryTransfer('envelope', '12345678')
      await importMemoryTransfer({ action: 'import', envelope: 'envelope', password: '12345678', confirmed: true, targets: [] })
      await rebindMemoryProject('id', 'E:\\mem')
      await duplicateMemoryProject('key', 'E:\\copy')
      expect(fetchMock).toHaveBeenCalledTimes(5)
      for (const call of fetchMock.mock.calls as unknown[][]) {
        expect(call[0]).toBe(MEMORY_TRANSFER_PATH)
        const init = call[1] as RequestInit
        expect(init.method).toBe('POST')
        expect(init.credentials).toBe('same-origin')
        expect((init.headers as Record<string, string>)['content-type']).toBe('application/json')
      }
      const bodies = (fetchMock.mock.calls as unknown[][]).map(call => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>)
      expect(bodies.map(body => body.action)).toEqual(['export', 'preview', 'import', 'rebind', 'duplicate'])
      expect(bodies[0]).toEqual({ action: 'export', projectKeys: ['a'], includeWorkHistory: false, password: '12345678' })
      expect(bodies[3]).toEqual({ action: 'rebind', projectId: 'id', rootPath: 'E:\\mem' })
      expect(bodies[4]).toEqual({ action: 'duplicate', sourceProjectKey: 'key', targetRootPath: 'E:\\copy' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
