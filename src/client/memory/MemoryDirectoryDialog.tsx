import { useState, type CSSProperties } from 'react'
import { Button, Input, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemoryProjectSummaryDto } from '../../shared/memory-contracts.ts'
import { duplicateMemoryProject, rebindMemoryProject } from './management-api.ts'
import type { MemoryLocaleKey } from './locales.ts'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

export interface MemoryDirectoryDialogProps {
  readonly t: Translate
  readonly projects: readonly MemoryProjectSummaryDto[]
  readonly onClose: () => void
  readonly onSuccess: (text: string) => void
  readonly onChanged: () => void
  readonly pickDirectory?: () => Promise<string | null>
}

interface DirectoryAction {
  readonly kind: 'rebind' | 'duplicate'
  readonly project: MemoryProjectSummaryDto
}

const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10 }
const rowStyle: CSSProperties = { border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', display: 'flex', flexDirection: 'column', gap: 5, padding: '10px 12px' }
const rowHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 8px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0, wordBreak: 'break-all' }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const labelStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' }
const actionsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const pathRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const pathInputStyle: CSSProperties = { flex: '1 1 220px', minWidth: 160, width: '100%' }

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function projectLabel(t: Translate, project: MemoryProjectSummaryDto): string {
  return project.rootPath ?? t('unknownProject') + ' (' + project.projectKey.slice(0, 8) + ')'
}

export function MemoryDirectoryDialog({ t, projects, onClose, onSuccess, onChanged, pickDirectory }: MemoryDirectoryDialogProps): React.JSX.Element {
  const [action, setAction] = useState<DirectoryAction | null>(null)
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const openAction = (kind: DirectoryAction['kind'], project: MemoryProjectSummaryDto): void => {
    setAction({ kind, project })
    setPath('')
    setError(null)
  }

  const pick = async (): Promise<void> => {
    if (pickDirectory === undefined || busy) return
    setBusy(true)
    setError(null)
    try {
      const picked = await pickDirectory()
      if (picked !== null) setPath(picked)
    } catch (caught) {
      setError(t('transferPickDirectoryFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (): Promise<void> => {
    if (action === null || busy) return
    const rootPath = path.trim()
    if (rootPath === '') { setError(t('transferPathRequired')); return }
    setBusy(true)
    setError(null)
    try {
      if (action.kind === 'rebind') {
        const projectId = action.project.projectId
        if (projectId === undefined || projectId === null) { setError(t('transferNoProjectId')); return }
        await rebindMemoryProject(projectId, rootPath)
        onSuccess(t('transferRebindSuccess'))
      } else {
        const value = await duplicateMemoryProject(action.project.projectKey, rootPath)
        onSuccess(t('transferDuplicateSuccess', { records: String(value.recordCount) }))
      }
      onChanged()
      onClose()
    } catch (caught) {
      setError(t(action.kind === 'rebind' ? 'transferRebindFailed' : 'transferDuplicateFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  const title = action === null ? t('transferDirectoryTitle')
    : action.kind === 'rebind' ? t('transferRebindTitle') : t('transferDuplicateTitle')
  const description = action === null ? t('transferDirectoryDescription')
    : action.kind === 'rebind' ? t('transferRebindDescription', { id: action.project.projectId ?? '' }) : t('transferDuplicateDescription')

  return <Modal open onClose={() => { if (!busy) onClose() }} title={title} description={description} closeLabel={t('close')}
    footer={action === null
      ? <Button variant="outline" size="md" onClick={onClose}>{t('transferDirectoryClose')}</Button>
      : <>
        <Button variant="outline" size="md" disabled={busy} onClick={() => { setAction(null); setPath(''); setError(null) }}>{t('transferDirectoryBack')}</Button>
        <Button variant="primary" size="md" disabled={busy} onClick={() => { void submit() }}>{busy
          ? t(action.kind === 'rebind' ? 'transferRebinding' : 'transferDuplicating')
          : t(action.kind === 'rebind' ? 'transferRebindAction' : 'transferDuplicateAction')}</Button>
      </>}>
    {action === null ? <div style={sectionStyle}>
      {projects.length === 0 && <p style={metaStyle}>{t('noProjects')}</p>}
      {projects.map(project => <div key={project.projectKey} style={rowStyle} data-transfer-directory-project={project.projectKey}>
        <div style={rowHeadStyle}>
          <strong>{projectLabel(t, project)}</strong>
          {project.rootPath === null && <Tag tone="neutral">{t('transferOrphanTag')}</Tag>}
        </div>
        <p style={metaStyle}>{t('transferProjectCount', { count: String(project.count) })} · {project.projectId !== undefined && project.projectId !== null
          ? t('transferProjectIdentity', { id: project.projectId }) : t('transferNoProjectId')}</p>
        <div style={actionsStyle}>
          {project.projectId !== undefined && project.projectId !== null && <Button variant="outline" size="sm" disabled={busy}
            onClick={() => { openAction('rebind', project) }}>{t('transferRebind')}</Button>}
          <Button variant="outline" size="sm" disabled={busy} onClick={() => { openAction('duplicate', project) }}>{t('transferDuplicate')}</Button>
        </div>
      </div>)}
    </div> : <div style={sectionStyle}>
      <p style={metaStyle}>{projectLabel(t, action.project)}</p>
      <div style={fieldStyle}>
        <label style={labelStyle}>{t('transferTargetPath')}</label>
        <div style={pathRowStyle}>
          <Input style={pathInputStyle} value={path} disabled={busy} placeholder={t('transferTargetPathPlaceholder')}
            aria-label={t('transferTargetPath')} onChange={event => { setPath(event.target.value) }} />
          {pickDirectory !== undefined && <Button variant="outline" size="sm" disabled={busy} onClick={() => { void pick() }}>{t('transferChooseDirectory')}</Button>}
        </div>
      </div>
      {error !== null && <p style={errorStyle} role="alert">{error}</p>}
    </div>}
  </Modal>
}
