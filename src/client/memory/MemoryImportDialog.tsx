import { useRef, useState, type ChangeEvent, type CSSProperties } from 'react'
import { Button, Checkbox, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  MEMORY_TRANSFER_FILE_SUFFIX, MEMORY_TRANSFER_MAX_ENVELOPE_CHARS,
  type MemoryTransferImportStatus,
  type MemoryTransferPreviewDto,
} from '../../shared/memory-transfer.ts'
import { importMemoryTransfer, previewMemoryTransfer } from './management-api.ts'
import type { MemoryLocaleKey } from './locales.ts'
import { MemoryImportProjectCard } from './MemoryImportProjectCard.tsx'
import {
  buildMemoryTransferImportTargets, createMemoryTransferImportDrafts,
  type MemoryTransferImportDraft, type MemoryTransferImportDraftMap,
} from './memory-transfer-model.ts'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

export interface MemoryImportDialogProps {
  readonly t: Translate
  readonly onClose: () => void
  readonly onSuccess: (text: string) => void
  readonly onChanged: () => void
  readonly pickDirectory?: () => Promise<string | null>
}

const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12 }
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const labelStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const cardStyle: CSSProperties = { border: '0.5px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px' }
const pathRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const footerNoteStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 }
const hiddenFileInputStyle: CSSProperties = { display: 'none' }

const IMPORT_STATUS_KEYS: Record<MemoryTransferImportStatus, MemoryLocaleKey> = {
  imported: 'transferImportStatusImported', partial: 'transferImportStatusPartial', unchanged: 'transferImportStatusUnchanged',
  conflict: 'transferImportStatusConflict', failed: 'transferImportStatusFailed',
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function buildErrorText(t: Translate, error: 'noProjects' | 'rootPathRequired' | 'existingRequired'): string {
  if (error === 'noProjects') return t('transferImportNoSelection')
  if (error === 'rootPathRequired') return t('transferImportRootPathRequired')
  return t('transferImportExistingRequired')
}

export function MemoryImportDialog({ t, onClose, onSuccess, onChanged, pickDirectory }: MemoryImportDialogProps): React.JSX.Element {
  const [fileName, setFileName] = useState('')
  const [fileText, setFileText] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<MemoryTransferPreviewDto | null>(null)
  const [drafts, setDrafts] = useState<MemoryTransferImportDraftMap>({})
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<typeof importMemoryTransfer>> | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const updateDraft = (sourceProjectId: string, patch: Partial<MemoryTransferImportDraft>): void => {
    setConfirmed(false)
    setDrafts(current => {
      const previous = current[sourceProjectId]
      if (previous === undefined) return current
      return { ...current, [sourceProjectId]: { ...previous, ...patch } }
    })
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0]
    setPreview(null)
    setResult(null)
    setError(null)
    setConfirmed(false)
    setFileText('')
    setFileName(file?.name ?? '')
    if (file === undefined) return
    if (file.size > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) { setError(t('transferFileTooLarge')); return }
    setBusy(true)
    try {
      const text = await file.text()
      if (text.length > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) {
        setError(t('transferFileTooLarge'))
        return
      }
      setFileText(text)
    } catch (caught) {
      setError(t('transferFileReadFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  const handlePreview = async (): Promise<void> => {
    if (busy) return
    if (fileText === '') { setError(t('transferFileRequired')); return }
    if (password === '') { setError(t('transferPasswordRequired')); return }
    setBusy(true)
    setError(null)
    try {
      const value = await previewMemoryTransfer(fileText, password)
      setPreview(value)
      setDrafts(createMemoryTransferImportDrafts(value))
      setConfirmed(false)
    } catch (caught) {
      setError(t('transferActionFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  const handlePickDirectory = async (sourceProjectId: string): Promise<void> => {
    if (pickDirectory === undefined) return
    setBusy(true)
    setError(null)
    try {
      const picked = await pickDirectory()
      if (picked !== null) updateDraft(sourceProjectId, { rootPath: picked })
    } catch (caught) {
      setError(t('transferPickDirectoryFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  const handleImport = async (): Promise<void> => {
    if (busy || preview === null) return
    if (!confirmed) { setError(t('transferImportConfirmRequired')); return }
    const built = buildMemoryTransferImportTargets(preview, drafts)
    if (!built.ok) { setError(buildErrorText(t, built.error)); return }
    setBusy(true)
    setError(null)
    try {
      const value = await importMemoryTransfer({ action: 'import', envelope: fileText, password, confirmed: true, targets: built.targets })
      setResult(value)
      setPreview(null)
      setConfirmed(false)
      setPassword('')
      setFileText('')
      onChanged()
      if (value.results.every(item => item.status === 'imported' || item.status === 'unchanged')) onSuccess(t('transferImportResultSummary', { added: String(value.added), skipped: String(value.skippedDuplicates), conflicts: String(value.conflicts) }))
    } catch (caught) {
      setError(t('transferActionFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  if (result !== null) {
    return <Modal open onClose={onClose} title={t('transferImportResultTitle')} closeLabel={t('close')}
      footer={<Button variant="primary" size="md" onClick={onClose}>{t('transferImportResultClose')}</Button>}>
      <div style={sectionStyle}>
        <p style={metaStyle} role="status">{t('transferImportResultSummary', { added: String(result.added), skipped: String(result.skippedDuplicates), conflicts: String(result.conflicts) })}</p>
        {result.results.map(item => <div key={item.sourceProjectId} style={cardStyle} data-transfer-result={item.sourceProjectId}>
          <p style={metaStyle}>{t('transferImportResultLine', {
            project: item.targetProjectId ?? item.sourceProjectId, status: t(IMPORT_STATUS_KEYS[item.status]),
            added: String(item.added), skipped: String(item.skippedDuplicates), conflicts: String(item.conflicts),
          })}</p>
          {item.error !== undefined && <p style={errorStyle} role="alert">{item.error}</p>}
        </div>)}
      </div>
    </Modal>
  }

  if (preview !== null) {
    return <Modal open onClose={() => { if (!busy) onClose() }} title={t('transferPreviewTitle')} closeLabel={t('close')}
      footer={<>
        <Button variant="outline" size="md" disabled={busy} onClick={() => { setPreview(null); setDrafts({}); setConfirmed(false); setError(null) }}>{t('transferImportBack')}</Button>
        <Button variant="primary" size="md" disabled={busy || !confirmed} onClick={() => { void handleImport() }}>{busy ? t('transferImporting') : t('transferImportAction')}</Button>
      </>}>
      <div style={sectionStyle}>
        <p style={metaStyle}>{t('transferPreviewSummary', { projects: String(preview.projectCount), records: String(preview.recordCount), revisions: String(preview.revisionCount) })}</p>
        <p style={metaStyle}>{preview.includeWorkHistory ? t('transferPreviewWorkHistory') : t('transferPreviewNoWorkHistory')}</p>
        {preview.projects.map((project, index) => <MemoryImportProjectCard key={project.sourceProjectId} t={t} project={project} index={index}
          draft={drafts[project.sourceProjectId]} disabled={busy} onDraft={updateDraft} onPickDirectory={id => { void handlePickDirectory(id) }}
          canPickDirectory={pickDirectory !== undefined} />)}
        <div style={footerNoteStyle}>
          <p style={metaStyle}>{t('transferImportSkipDuplicates')}</p>
          <Checkbox checked={confirmed} disabled={busy} label={t('transferImportConfirm')} onChange={setConfirmed} />
          {error !== null && <p style={errorStyle} role="alert">{error}</p>}
        </div>
      </div>
    </Modal>
  }

  return <Modal open onClose={() => { if (!busy) onClose() }} title={t('transferImportTitle')}
    description={t('transferImportDescription')} closeLabel={t('close')}
    footer={<>
      <Button variant="outline" size="md" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" size="md" disabled={busy} onClick={() => { void handlePreview() }}>{busy ? t('transferPreviewing') : t('transferDecryptPreview')}</Button>
    </>}>
    <div style={sectionStyle}>
      <div style={fieldStyle}>
        <label style={labelStyle}>{t('transferChooseFile')}</label>
        <div style={pathRowStyle}>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => { if (fileInputRef.current !== null) { fileInputRef.current.value = ''; fileInputRef.current.click() } }}>{t('transferChooseFile')}</Button>
          <span style={metaStyle}>{fileName === '' ? t('transferFileNotChosen') : fileName}</span>
        </div>
        <input ref={fileInputRef} type="file" style={hiddenFileInputStyle} accept={MEMORY_TRANSFER_FILE_SUFFIX} aria-label={t('transferChooseFile')} disabled={busy}
          onChange={event => { void handleFileChange(event) }} />
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>{t('transferPassword')}</label>
        <Input type="password" autoComplete="off" spellCheck={false} value={password} disabled={busy} aria-label={t('transferPassword')}
          onChange={event => { setPassword(event.target.value) }} />
      </div>
      {error !== null && <p style={errorStyle} role="alert">{error}</p>}
    </div>
  </Modal>
}
