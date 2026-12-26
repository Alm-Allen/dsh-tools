import { useState, type CSSProperties } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemoryProjectSummaryDto } from '../../shared/memory-contracts.ts'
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
const headingStyle: CSSProperties = { alignItems: 'flex-start', display: 'flex', flexDirection: 'column', gap: 4 }
const titleStyle: CSSProperties = { fontSize: 16, fontWeight: 600, lineHeight: '24px', margin: 0 }
const descriptionStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, lineHeight: '20px', margin: 0 }
const actionsStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }

export function MemoryTransferPanel({ t, projects, onSuccess, onChanged, pickDirectory }: MemoryTransferPanelProps): React.JSX.Element {
  const transferable = projects.filter(project => project.projectId)
  const [exportOpen, setExportOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [directoryOpen, setDirectoryOpen] = useState(false)

  return <section style={panelStyle} data-memory-transfer>
    <div style={headingStyle}>
      <h3 style={titleStyle}>{t('transferSection')}</h3>
      <p style={descriptionStyle}>{t('transferDescription')}</p>
      <p style={descriptionStyle}>{t('transferDirectoryHint')}</p>
    </div>
    <div style={actionsStyle}>
      <Button variant="outline" size="sm" disabled={transferable.length === 0} onClick={() => { setExportOpen(true) }}>{t('transferExport')}</Button>
      <Button variant="outline" size="sm" onClick={() => { setImportOpen(true) }}>{t('transferImport')}</Button>
      <Button variant="ghost" size="sm" disabled={transferable.length === 0} onClick={() => { setDirectoryOpen(true) }}>{t('transferDirectory')}</Button>
    </div>
    {exportOpen && <MemoryExportDialog t={t} projects={transferable} onClose={() => { setExportOpen(false) }} onSuccess={onSuccess} />}
    {importOpen && <MemoryImportDialog t={t} onClose={() => { setImportOpen(false) }} onSuccess={onSuccess} onChanged={onChanged} pickDirectory={pickDirectory} />}
    {directoryOpen && <MemoryDirectoryDialog t={t} projects={transferable} onClose={() => { setDirectoryOpen(false) }} onSuccess={onSuccess} onChanged={onChanged} pickDirectory={pickDirectory} />}
  </section>
}
