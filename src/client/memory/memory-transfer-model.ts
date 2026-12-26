import {
  MEMORY_TRANSFER_MAX_PASSWORD_LENGTH,
  MEMORY_TRANSFER_MIN_PASSWORD_LENGTH,
  type MemoryTransferImportTargetDto,
  type MemoryTransferImportTargetMode,
  type MemoryTransferPreviewDto,
} from '../../shared/memory-transfer.ts'

export interface MemoryTransferImportDraft {
  readonly selected: boolean
  readonly mode: MemoryTransferImportTargetMode
  readonly rootPath: string
}

export type MemoryTransferImportDraftMap = Readonly<Record<string, MemoryTransferImportDraft>>

export type MemoryTransferExportValidation =
  | 'selectProject'
  | 'passwordTooShort'
  | 'passwordTooLong'
  | 'passwordMismatch'
  | null

export function validateMemoryTransferExport(
  projectKeys: readonly string[],
  password: string,
  passwordConfirm: string,
): MemoryTransferExportValidation {
  if (projectKeys.length === 0) return 'selectProject'
  if (password.length < MEMORY_TRANSFER_MIN_PASSWORD_LENGTH) return 'passwordTooShort'
  if (password.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH) return 'passwordTooLong'
  if (password !== passwordConfirm) return 'passwordMismatch'
  return null
}

export function createMemoryTransferImportDrafts(preview: MemoryTransferPreviewDto): Record<string, MemoryTransferImportDraft> {
  const drafts: Record<string, MemoryTransferImportDraft> = {}
  for (const project of preview.projects) {
    drafts[project.sourceProjectId] = {
      selected: true,
      mode: project.existingProject !== null && project.existingProject.rootPath !== null ? 'existing' : 'bind',
      rootPath: '',
    }
  }
  return drafts
}

export type MemoryTransferImportBuild =
  | { readonly ok: true; readonly targets: readonly MemoryTransferImportTargetDto[] }
  | { readonly ok: false; readonly error: 'noProjects' | 'rootPathRequired' | 'existingRequired' }

export function buildMemoryTransferImportTargets(
  preview: MemoryTransferPreviewDto,
  drafts: MemoryTransferImportDraftMap,
): MemoryTransferImportBuild {
  const targets: MemoryTransferImportTargetDto[] = []
  for (const project of preview.projects) {
    const draft = drafts[project.sourceProjectId]
    if (draft === undefined || !draft.selected) continue
    if (draft.mode === 'existing') {
      if (project.existingProject === null) return { ok: false, error: 'existingRequired' }
      targets.push({ sourceProjectId: project.sourceProjectId, mode: 'existing', projectKey: project.existingProject.projectKey })
      continue
    }
    const rootPath = draft.rootPath.trim()
    if (rootPath === '') return { ok: false, error: 'rootPathRequired' }
    targets.push({ sourceProjectId: project.sourceProjectId, mode: draft.mode, rootPath })
  }
  if (targets.length === 0) return { ok: false, error: 'noProjects' }
  return { ok: true, targets }
}
