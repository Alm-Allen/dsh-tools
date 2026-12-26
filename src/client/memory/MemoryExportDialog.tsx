import { useState, type CSSProperties } from 'react'
import { Button, Checkbox, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  MEMORY_TRANSFER_MAX_PASSWORD_LENGTH, MEMORY_TRANSFER_MIN_PASSWORD_LENGTH,
} from '../../shared/memory-transfer.ts'
import type { MemoryProjectSummaryDto } from '../../shared/memory-contracts.ts'
import { exportMemoryTransfer } from './management-api.ts'
import type { MemoryLocaleKey } from './locales.ts'
import { validateMemoryTransferExport } from './memory-transfer-model.ts'

type Translate = (key: MemoryLocaleKey, params?: Record<string, string>) => string

export interface MemoryExportDialogProps {
  readonly t: Translate
  readonly projects: readonly MemoryProjectSummaryDto[]
  readonly onClose: () => void
  readonly onSuccess: (text: string) => void
}

const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4 }
const labelStyle: CSSProperties = { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const errorStyle: CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', margin: 0 }
const projectListStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflow: 'auto', padding: '4px 0' }
const sectionStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12 }

function errorText(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

function downloadEnvelope(fileName: string, envelope: string): void {
  const url = URL.createObjectURL(new Blob([envelope], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function validationText(t: Translate, validation: Exclude<ReturnType<typeof validateMemoryTransferExport>, null>): string {
  if (validation === 'selectProject') return t('transferSelectAtLeastOne')
  if (validation === 'passwordTooShort') return t('transferPasswordTooShort', { count: String(MEMORY_TRANSFER_MIN_PASSWORD_LENGTH) })
  if (validation === 'passwordTooLong') return t('transferPasswordTooLong', { count: String(MEMORY_TRANSFER_MAX_PASSWORD_LENGTH) })
  return t('transferPasswordMismatch')
}

export function MemoryExportDialog({ t, projects, onClose, onSuccess }: MemoryExportDialogProps): React.JSX.Element {
  const allKeys = projects.map(project => project.projectKey)
  const [selectedKeys, setSelectedKeys] = useState<readonly string[]>(() => allKeys)
  const [includeWorkHistory, setIncludeWorkHistory] = useState(true)
  const [password, setPassword] = useState('')
  const [passwordConfirm, setPasswordConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const selectedSet = new Set(selectedKeys)
  const allSelected = allKeys.length > 0 && allKeys.every(key => selectedSet.has(key))

  const toggleProject = (projectKey: string, checked: boolean): void => {
    setSelectedKeys(current => checked
      ? current.includes(projectKey) ? current : [...current, projectKey]
      : current.filter(key => key !== projectKey))
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    const validation = validateMemoryTransferExport(selectedKeys, password, passwordConfirm)
    if (validation !== null) {
      setError(validationText(t, validation))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await exportMemoryTransfer({ projectKeys: selectedKeys, includeWorkHistory, password })
      downloadEnvelope(result.fileName, result.envelope)
      onSuccess(t('transferExportSuccess', { projects: String(result.projectCount), records: String(result.recordCount) }))
      onClose()
    } catch (caught) {
      setError(t('transferActionFailed', { message: errorText(caught) }))
    } finally {
      setBusy(false)
    }
  }

  return <Modal open onClose={() => { if (!busy) onClose() }} title={t('transferExportTitle')}
    description={t('transferExportDescription')} closeLabel={t('close')}
    footer={<>
      <Button variant="outline" size="md" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" size="md" disabled={busy} onClick={() => { void submit() }}>{busy ? t('transferExporting') : t('transferExportAction')}</Button>
    </>}>
    <div style={sectionStyle}>
      <div style={fieldStyle}>
        <Checkbox checked={allSelected} indeterminate={selectedKeys.length > 0 && !allSelected} disabled={busy}
          label={t('transferSelectAll')} onChange={checked => { setSelectedKeys(checked ? allKeys : []) }} />
        <div style={projectListStyle}>
          {projects.map(project => <Checkbox key={project.projectKey} checked={selectedSet.has(project.projectKey)} disabled={busy}
            label={(project.rootPath ?? t('unknownProject') + ' (' + project.projectKey.slice(0, 8) + ')') + ' · ' + String(project.count)}
            onChange={checked => { toggleProject(project.projectKey, checked) }} />)}
        </div>
        <p style={metaStyle}>{t('transferSelectedCount', { count: String(selectedKeys.length), total: String(projects.length) })}</p>
      </div>
      <div style={fieldStyle}>
        <Checkbox checked={includeWorkHistory} disabled={busy} label={t('transferIncludeWorkHistory')}
          onChange={setIncludeWorkHistory} />
        <p style={metaStyle}>{t('transferIncludeWorkHistoryHint')}</p>
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>{t('transferPassword')}</label>
        <Input type="password" autoComplete="new-password" spellCheck={false} value={password} disabled={busy}
          aria-label={t('transferPassword')} placeholder={t('transferPasswordPlaceholder', { count: String(MEMORY_TRANSFER_MIN_PASSWORD_LENGTH) })}
          onChange={event => { setPassword(event.target.value) }} />
      </div>
      <div style={fieldStyle}>
        <label style={labelStyle}>{t('transferPasswordConfirm')}</label>
        <Input type="password" autoComplete="new-password" spellCheck={false} value={passwordConfirm} disabled={busy}
          aria-label={t('transferPasswordConfirm')} onChange={event => { setPasswordConfirm(event.target.value) }} />
      </div>
      <p style={metaStyle}>{t('transferPasswordHint')}</p>
      {error !== null && <p style={errorStyle} role="alert">{error}</p>}
    </div>
  </Modal>
}
