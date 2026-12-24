import type { NotificationRecord } from './center.ts'

export function DesktopUpdateProgress({ record }: { record: NotificationRecord }): React.JSX.Element | null {
  const action = record.action
  if (action?.type !== 'desktop-update' || action.phase !== 'downloading') return null
  return <progress max={100} value={action.percent} aria-label={record.message} style={{
    display: 'block', width: '100%', height: 8, marginTop: 4, accentColor: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)',
  }} />
}
