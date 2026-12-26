import type { CSSProperties } from 'react'
import { Button, Checkbox, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemoryTransferPreviewProjectDto } from '../../shared/memory-transfer.ts'
import type { MemoryLocaleKey } from './locales.ts'
import type { MemoryTransferImportDraft } from './memory-transfer-model.ts'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

const cardStyle: CSSProperties = { border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px' }
const cardHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 8px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const labelStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' }
const pathRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const pathInputStyle: CSSProperties = { flex: '1 1 220px', minWidth: 160, width: '100%' }
const sampleListStyle: CSSProperties = { margin: 0, paddingLeft: 18 }

function sampleText(sample: { readonly title: string; readonly revision: number; readonly id: string }): string {
  return (sample.title || sample.id) + ' · v' + String(sample.revision)
}

export interface MemoryImportProjectCardProps {
  readonly t: Translate
  readonly project: MemoryTransferPreviewProjectDto
  readonly index: number
  readonly draft: MemoryTransferImportDraft | undefined
  readonly disabled: boolean
  readonly canPickDirectory: boolean
  readonly onDraft: (sourceProjectId: string, patch: Partial<MemoryTransferImportDraft>) => void
  readonly onPickDirectory: (sourceProjectId: string) => void
}

export function MemoryImportProjectCard({ t, project, index, draft, disabled, canPickDirectory, onDraft, onPickDirectory }: MemoryImportProjectCardProps): React.JSX.Element | null {
  if (draft === undefined) return null
  const isNew = draft.mode === 'new'
  const showPath = draft.mode !== 'existing'
  return <article style={cardStyle} data-transfer-project={project.sourceProjectId}>
    <div style={cardHeadStyle}>
      <Checkbox checked={draft.selected} disabled={disabled} label={t('transferImportInclude')} onChange={checked => { onDraft(project.sourceProjectId, { selected: checked }) }} />
      <strong>{project.projectName || t('transferProjectIndex', { index: String(index + 1) })}</strong>
      <span style={metaStyle}>{t('transferSourceId', { id: project.sourceProjectId })}</span>
    </div>
    <p style={metaStyle}>{t('transferRecordCounts', { records: String(project.recordCount), knowledge: String(project.knowledgeCount), workHistory: String(project.workHistoryCount), revisions: String(project.revisionCount) })}</p>
    <p style={metaStyle}>{t('transferStatusCounts', { active: String(project.statusCounts.active), review: String(project.statusCounts.needs_review), conflict: String(project.statusCounts.conflicted), superseded: String(project.statusCounts.superseded) })}</p>
    <div style={cardHeadStyle}>
      <Tag tone="neutral">{t('transferNewCount', { count: String(isNew ? project.recordCount : project.newCount) })}</Tag>
      <Tag tone="neutral">{t('transferDuplicateCount', { count: String(isNew ? 0 : project.duplicateCount) })}</Tag>
      <Tag tone="neutral">{t('transferConflictCount', { count: String(isNew ? 0 : project.conflictCount) })}</Tag>
    </div>
    {!isNew && project.conflictSamples.length > 0 && <div><span style={metaStyle}>{t('transferConflictSamples')}</span><ul style={sampleListStyle}>{project.conflictSamples.map(sample => <li key={sample.id}>{sampleText(sample)}</li>)}</ul></div>}
    {!isNew && project.duplicateSamples.length > 0 && <div><span style={metaStyle}>{t('transferDuplicateSamples')}</span><ul style={sampleListStyle}>{project.duplicateSamples.map(sample => <li key={sample.id}>{sampleText(sample)}</li>)}</ul></div>}
    {project.existingProject !== null ? <p style={metaStyle}>{t('transferExistingProject')} · {project.existingProject.rootPath !== null
      ? t('transferExistingProjectDetail', { path: project.existingProject.rootPath, count: String(project.existingProject.count) })
      : t('transferOrphanProject')}</p> : <p style={metaStyle}>{t('transferNoExistingProject')}</p>}
    <div style={fieldStyle}>
      <label style={labelStyle}>{t('transferTargetMode')}</label>
      <select aria-label={t('transferTargetMode')} value={draft.mode} disabled={disabled}
        onChange={event => { onDraft(project.sourceProjectId, { mode: event.target.value as MemoryTransferImportDraft['mode'] }) }}>
        {project.existingProject !== null && <option value="existing">{t('transferModeExisting')}</option>}
        <option value="bind">{t('transferModeBind')}</option>
        <option value="new">{t('transferModeNew')}</option>
      </select>
    </div>
    {showPath && <div style={fieldStyle}>
      <label style={labelStyle}>{t('transferTargetPath')}</label>
      <div style={pathRowStyle}>
        <Input style={pathInputStyle} value={draft.rootPath} disabled={disabled} placeholder={t('transferTargetPathPlaceholder')}
          aria-label={t('transferTargetPath')} onChange={event => { onDraft(project.sourceProjectId, { rootPath: event.target.value }) }} />
        {canPickDirectory && <Button variant="outline" size="sm" disabled={disabled} onClick={() => { onPickDirectory(project.sourceProjectId) }}>{t('transferChooseDirectory')}</Button>}
      </div>
    </div>}
  </article>
}
