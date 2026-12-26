import { useRef, useState, type CSSProperties } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemoryProjectSummaryDto } from '../../shared/memory-contracts.ts'
import {
  MEMORY_TRANSFER_FILE_SUFFIX, MEMORY_TRANSFER_MAX_ENVELOPE_CHARS, MEMORY_TRANSFER_MAX_PASSWORD_LENGTH,
  MEMORY_TRANSFER_MIN_PASSWORD_LENGTH, type MemoryTransferPreviewDto,
} from '../../shared/memory-transfer.ts'
import { LabelInfo } from '../settings-components.tsx'
import { previewMemoryTransfer } from './management-api.ts'
import { MemoryDirectoryDialog } from './MemoryDirectoryDialog.tsx'
import { MemoryExportDialog } from './MemoryExportDialog.tsx'
import { MemoryImportDialog } from './MemoryImportDialog.tsx'
import type { MemoryLocaleKey } from './locales.ts'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

export interface MemoryTransferPanelProps {
  readonly t: Translate
  readonly projects: readonly MemoryProjectSummaryDto[]
  readonly onSuccess: (text: string) => void
  readonly onChanged: () => void
  readonly pickDirectory?: () => Promise<string | null>
}

const panelStyle: CSSProperties = { borderTop: '0.5px solid var(--dsw-alias-border-l2)', display: 'flex', flexDirection: 'column', gap: 10, paddingTop: 16 }
const headingStyle: CSSProperties = { alignItems: 'center', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }
const titleStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 500, lineHeight: '22px', margin: 0 }
const cardsStyle: CSSProperties = { display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))' }
const cardStyle: CSSProperties = {
  background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2))',
  border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))',
  borderRadius: 'var(--dsw-radius-xl)', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, padding: '12px 16px',
}
const controlsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, minWidth: 0 }
const inputStyle: CSSProperties = { flex: '1 1 140px', minWidth: 0, width: '100%' }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, margin: 0, overflowWrap: 'anywhere' }

export function MemoryTransferPanel({ t, projects, onSuccess, onChanged, pickDirectory }: MemoryTransferPanelProps): React.JSX.Element {
  const transferable = projects.filter(project => project.projectId)
  const [exportPassword, setExportPassword] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  const [importPassword, setImportPassword] = useState('')
  const [backup, setBackup] = useState<{ fileName: string; envelope: string; preview: MemoryTransferPreviewDto } | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const [directoryOpen, setDirectoryOpen] = useState(false)
  const noProjects = transferable.length === 0
  const exportPlaceholder = t('transferPasswordPlaceholder', { count: String(MEMORY_TRANSFER_MIN_PASSWORD_LENGTH) })
  const tooLong = t('transferPasswordTooLong', { count: String(MEMORY_TRANSFER_MAX_PASSWORD_LENGTH) })

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file || previewing || backup) return
    setImportError(null)
    if (file.size > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) { setImportError(t('transferFileTooLarge')); return }
    setPreviewing(true)
    try {
      const envelope = await file.text()
      if (!envelope.length) { setImportError(t('transferFileRequired')); return }
      if (envelope.length > MEMORY_TRANSFER_MAX_ENVELOPE_CHARS) { setImportError(t('transferFileTooLarge')); return }
      const preview = await previewMemoryTransfer(envelope, importPassword)
      setBackup({ fileName: file.name, envelope, preview })
    } catch (error) {
      setImportError(t('transferActionFailed', { message: error instanceof Error ? error.message : String(error) }))
    } finally {
      setPreviewing(false)
    }
  }

  return <section style={panelStyle} data-memory-transfer>
    <div style={headingStyle}>
      <h3 style={titleStyle}>{t('transferSection')}
        <LabelInfo label={t('transferSection')} text={`${t('transferDescription')}\n${t('transferDirectoryHint')}`} />
      </h3>
      <Button variant="outline" size="sm" disabled={noProjects || previewing} onClick={() => { setDirectoryOpen(true) }}>{t('transferDirectory')}</Button>
    </div>
    <div style={cardsStyle}>
      <section style={cardStyle}>
        <h4 style={titleStyle}>{t('transferExport')}<LabelInfo label={t('transferExport')} text={t('transferExportHint')} /></h4>
        <div style={controlsStyle}>
          <Input style={inputStyle} type="password" autoComplete="off" spellCheck={false} aria-label={exportPlaceholder} placeholder={exportPlaceholder}
            value={exportPassword} disabled={noProjects || exportOpen} onChange={event => { setExportPassword(event.target.value) }} />
          <Button variant="primary" size="md" disabled={noProjects || previewing || exportPassword.length < MEMORY_TRANSFER_MIN_PASSWORD_LENGTH || exportPassword.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH}
            onClick={() => { setExportOpen(true) }}>{t('transferExportButton')}</Button>
        </div>
        {exportPassword.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH && <p style={errorStyle} role="alert">{tooLong}</p>}
      </section>
      <section style={cardStyle}>
        <h4 style={titleStyle}>{t('transferImport')}<LabelInfo label={t('transferImport')} text={t('transferImportDescription')} /></h4>
        <div style={controlsStyle}>
          <Input style={inputStyle} type="password" autoComplete="off" spellCheck={false} aria-label={t('transferImportPlaceholder')} placeholder={t('transferImportPlaceholder')}
            value={importPassword} disabled={previewing || backup !== null} onChange={event => { setImportPassword(event.target.value); setImportError(null) }} />
          <Button variant="primary" size="md" disabled={previewing || importPassword.length < MEMORY_TRANSFER_MIN_PASSWORD_LENGTH || importPassword.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH}
            onClick={() => fileInput.current?.click()}>{previewing ? t('transferPreviewing') : t('transferImportButton')}</Button>
          <input ref={fileInput} type="file" hidden accept={MEMORY_TRANSFER_FILE_SUFFIX} aria-label={t('transferChooseFile')}
            onChange={event => { void handleFile(event.target.files?.[0]); event.target.value = '' }} />
        </div>
        {importPassword.length > MEMORY_TRANSFER_MAX_PASSWORD_LENGTH && <p style={errorStyle} role="alert">{tooLong}</p>}
        {importError && <p style={errorStyle} role="alert">{importError}</p>}
      </section>
    </div>
    {exportOpen && <MemoryExportDialog t={t} projects={transferable} password={exportPassword} onSuccess={onSuccess}
      onClose={() => { setExportOpen(false); setExportPassword('') }} />}
    {backup && <MemoryImportDialog t={t} {...backup} password={importPassword} onSuccess={onSuccess} pickDirectory={pickDirectory}
      onClose={() => { setBackup(null); setImportPassword('') }} onChanged={() => { setImportPassword(''); onChanged() }} />}
    {directoryOpen && <MemoryDirectoryDialog t={t} projects={transferable} onClose={() => { setDirectoryOpen(false) }} onSuccess={onSuccess} onChanged={onChanged} pickDirectory={pickDirectory} />}
  </section>
}
