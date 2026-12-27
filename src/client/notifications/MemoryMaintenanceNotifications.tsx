import { useState, useSyncExternalStore } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemoryMaintenanceQuestionDto } from '../../shared/memory-maintenance.ts'
import type { NotificationLocaleKey } from './locales.ts'
import {
  groupMemoryMaintenanceQuestions, isDirectoryQuestion, type MemoryMaintenanceController, type MemoryMaintenanceProjectGroup, type MemoryMaintenanceSnapshot,
} from './memory-maintenance-notifications.ts'
import {
  notificationBodyTextStyle, notificationMetaTextStyle, notificationMessageTextStyle,
  notificationSecondaryButtonProps, notificationTitleTextStyle,
} from './notification-styles.ts'

const sectionStyle: React.CSSProperties = {
  borderBottom: '0.5px solid var(--dsw-alias-border-l1)', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 6,
  maxHeight: 'min(480px, 65dvh)', minHeight: 0, overflowY: 'auto', padding: '4px 4px 8px', scrollPaddingBottom: 48,
}
const sectionHeaderStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', gap: 8, justifyContent: 'space-between', padding: '0 2px' }
const sectionTitleStyle: React.CSSProperties = { ...notificationTitleTextStyle, fontSize: 14 }
const sectionCountStyle: React.CSSProperties = { ...notificationMetaTextStyle, flex: 'none' }
const loadingStyle: React.CSSProperties = { ...notificationMetaTextStyle, padding: '0 2px' }
const groupStyle: React.CSSProperties = {
  border: '0.5px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-md)', boxSizing: 'border-box', padding: '7px 8px',
}
const groupSummaryStyle: React.CSSProperties = {
  color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', fontSize: 14, fontWeight: 600, lineHeight: '22px', overflowWrap: 'anywhere',
}
const groupCountStyle: React.CSSProperties = { ...notificationMetaTextStyle, fontWeight: 400, marginLeft: 8 }
const questionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 }
const promptStyle: React.CSSProperties = { ...notificationBodyTextStyle, color: 'var(--dsw-alias-label-primary)', overflowWrap: 'anywhere' }
const impactStyle: React.CSSProperties = { ...notificationMessageTextStyle, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }
const optionListStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }
const optionButtonStyle: React.CSSProperties = { ...notificationSecondaryButtonProps.style, height: 'auto', minHeight: 28, overflowWrap: 'anywhere', padding: '4px 8px', whiteSpace: 'normal' }
const directoryRowStyle: React.CSSProperties = { alignItems: 'center', display: 'flex', gap: 6, justifyContent: 'space-between', minHeight: 32, padding: '0 4px' }
const directoryLabelStyle: React.CSSProperties = { display: 'flex', minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'normal' }
const directoryReasonStyle: React.CSSProperties = { ...impactStyle, fontSize: 13, lineHeight: '20px', margin: '0 4px 6px 28px' }
const directoryFooterStyle: React.CSSProperties = {
  ...optionListStyle, background: 'var(--dsw-alias-bg-layer-1)', borderTop: '0.5px solid var(--dsw-alias-border-l2)',
  bottom: 0, padding: '7px 2px 2px', position: 'sticky', zIndex: 1,
}
const statusStyle: React.CSSProperties = { ...notificationMetaTextStyle, color: 'var(--dsw-alias-label-secondary)' }
const errorStyle: React.CSSProperties = { color: 'var(--dsw-alias-state-error-primary)', display: 'block', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }
const retryStyle: React.CSSProperties = {
  background: 'transparent', border: 0, color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12,
  lineHeight: '18px', padding: 0, textDecoration: 'underline',
}
const deferredStyle: React.CSSProperties = { ...notificationMetaTextStyle, padding: '0 2px' }
const deferredItemStyle: React.CSSProperties = { alignItems: 'baseline', display: 'flex', gap: 8, justifyContent: 'space-between', padding: '4px 2px' }

export interface MemoryMaintenanceNotificationsProps {
  readonly controller: MemoryMaintenanceController
  readonly t: (key: NotificationLocaleKey, params?: Record<string, string>) => string
}

function QuestionCard({ question, snapshot, controller, t }: {
  readonly question: MemoryMaintenanceQuestionDto
  readonly snapshot: MemoryMaintenanceSnapshot
  readonly controller: MemoryMaintenanceController
  readonly t: MemoryMaintenanceNotificationsProps['t']
}): React.JSX.Element {
  const pending = snapshot.pendingIds.includes(question.id)
  const error = snapshot.errors[question.id]
  const review = question.options.some(option => option.value === 'accept')
  const options = [...question.options]
  if (!options.some(option => option.value === 'defer')) options.push({ value: 'defer', label: t('memoryMaintenanceDefer') })
  return <details data-memory-maintenance-question={question.id} style={{ marginTop: 8 }} open={error !== undefined || pending}>
    <summary data-memory-maintenance-prompt="" style={{ ...promptStyle, cursor: 'pointer' }}>{question.prompt}</summary>
    <div style={questionStyle}>
      {question.detail && <span data-memory-maintenance-impact="" style={impactStyle}>{t('memoryMaintenanceImpact', { detail: question.detail })}</span>}
      {review && <span data-memory-maintenance-option-impact="" style={statusStyle}>{t('memoryMaintenanceOptionAcceptImpact')}</span>}
      <div data-memory-maintenance-option-list="" role="group" aria-label={t('memoryMaintenanceOptions')} style={optionListStyle}>
        {options.map(option => {
          let label = option.label
          if (option.value === 'accept') label = t('memoryMaintenanceOptionAcceptLabel')
          if (option.value === 'keep' && review) label = t('memoryMaintenanceKeep')
          if (option.value === 'defer') label = t('memoryMaintenanceDefer')
          return <Button key={option.value} {...notificationSecondaryButtonProps} data-memory-maintenance-option={option.value}
            disabled={pending} style={optionButtonStyle} title={option.value === 'defer' ? t('memoryMaintenanceOptionDeferImpact') : undefined}
            onClick={() => { if (option.value === 'defer') controller.defer(question.id); else void controller.answer(question, option.value) }}>
            {label}
          </Button>
        })}
      </div>
      {pending && <span role="status" data-memory-maintenance-submitting="" style={statusStyle}>{t('memoryMaintenanceSubmitting')}</span>}
      {error !== undefined && <span role="alert" data-memory-maintenance-error="" style={errorStyle}>{t('memoryMaintenanceSubmitFailed', { message: error })}</span>}
    </div>
  </details>
}

function ProjectGroup({ group, single, snapshot, controller, t }: {
  readonly group: MemoryMaintenanceProjectGroup
  readonly single: boolean
  readonly snapshot: MemoryMaintenanceSnapshot
  readonly controller: MemoryMaintenanceController
  readonly t: MemoryMaintenanceNotificationsProps['t']
}): React.JSX.Element {
  const [selected, setSelected] = useState(new Map<string, number>())
  const [expandedId, setExpandedId] = useState<string>()
  const directories = group.questions.filter(isDirectoryQuestion)
  const otherQuestions = group.questions.filter(question => !isDirectoryQuestion(question))
  const selectedCount = directories.filter(question => selected.get(question.id) === question.revision).length
  const busy = directories.some(question => snapshot.pendingIds.includes(question.id))
  const disabled = busy || !selectedCount
  const onSubmit = (choice: 'register' | 'keep' | 'defer') => {
    if (disabled) return
    void controller.submitDirectories(group.projectKey, selected, choice)
    if (choice === 'defer') setSelected(new Map())
  }

  return <details data-memory-maintenance-group="" data-memory-maintenance-project={group.projectKey} style={groupStyle} open={single}>
    <summary data-memory-maintenance-project-toggle="" style={groupSummaryStyle}>
      {group.projectName}
      {!single && <span style={groupCountStyle}>{t('memoryMaintenanceProjectCount', { count: String(group.questions.length) })}</span>}
    </summary>
    {directories.length > 0 && <div data-memory-maintenance-directories="" role="group" aria-label={t('memoryRegistrationTitle')}>
      <div style={{ ...statusStyle, margin: '4px 4px 6px' }}>{t('memoryMaintenanceDirectoryHint')}</div>
      {directories.length > 1 && <div style={{ ...directoryRowStyle, borderBottom: '0.5px solid var(--dsw-alias-border-l2)' }}>
        <Checkbox label={t('memoryMaintenanceSelectAll')} checked={selectedCount === directories.length} disabled={busy}
          indeterminate={selectedCount > 0 && selectedCount < directories.length}
          onChange={checked => setSelected(new Map(checked ? directories.map(question => [question.id, question.revision]) : []))} />
        <span style={sectionCountStyle}>{t('memoryMaintenanceSelected', { selected: String(selectedCount), total: String(directories.length) })}</span>
      </div>}
      {directories.map(question => {
        const checked = selected.get(question.id) === question.revision
        const expanded = expandedId === question.id
        const error = snapshot.errors[question.id]
        const reasonLabel = t(expanded ? 'memoryMaintenanceHideReason' : 'memoryMaintenanceReason')
        return <div key={question.id} data-memory-maintenance-question={question.id} style={{
          background: checked ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent', borderRadius: 'var(--dsw-radius-sm)',
        }}>
          <div style={directoryRowStyle}>
            <div style={directoryLabelStyle}>
              <Checkbox label={question.directoryName} checked={checked} disabled={busy} onChange={next => {
                const selection = new Map(selected)
                if (next) selection.set(question.id, question.revision)
                else selection.delete(question.id)
                setSelected(selection)
              }} />
            </div>
            {question.detail && <Button size="sm" variant="ghost" style={{ ...statusStyle, padding: '0 4px', flex: 'none' }}
              aria-expanded={expanded} aria-label={reasonLabel + ' · ' + question.directoryName}
              onClick={() => setExpandedId(expanded ? undefined : question.id)}>{reasonLabel}</Button>}
          </div>
          {expanded && question.detail && <div style={directoryReasonStyle}>{question.detail}</div>}
          {error !== undefined && <span role="alert" style={{ ...errorStyle, marginLeft: 28 }}>{t('memoryMaintenanceSubmitFailed', { message: error })}</span>}
        </div>
      })}
      <div style={directoryFooterStyle} data-memory-maintenance-directory-actions="" aria-busy={busy}>
        <Button size="sm" variant="ghost" style={{ ...optionButtonStyle, marginInlineEnd: 'auto' }} disabled={disabled}
          title={t('memoryMaintenanceOptionDeferImpact')} onClick={() => onSubmit('defer')}>{t('memoryMaintenanceDefer')}</Button>
        {busy && <span style={statusStyle} role="status">{t('memoryMaintenanceSubmitting')}</span>}
        <Button {...notificationSecondaryButtonProps} style={optionButtonStyle} disabled={disabled}
          title={t('memoryMaintenanceOptionKeepImpact')} onClick={() => onSubmit('keep')}>{t('memoryMaintenanceSkip')}</Button>
        <Button size="sm" variant="primary" style={optionButtonStyle} disabled={disabled}
          title={t('memoryMaintenanceOptionRegisterImpact')} onClick={() => onSubmit('register')}>
          {t('memoryMaintenanceRegister')}
        </Button>
      </div>
    </div>}
    {otherQuestions.map(question => <QuestionCard key={question.id} question={question} snapshot={snapshot} controller={controller} t={t} />)}
  </details>
}

export function MemoryMaintenanceNotifications({ controller, t }: MemoryMaintenanceNotificationsProps): React.JSX.Element | null {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)
  const activeQuestions = snapshot.questions.filter(question => !snapshot.deferredIds.includes(question.id))
  const deferredQuestions = snapshot.questions.filter(question => snapshot.deferredIds.includes(question.id))
  const groups = groupMemoryMaintenanceQuestions(activeQuestions)
  const loading = snapshot.loading && !snapshot.loaded
  if (snapshot.questions.length === 0 && snapshot.loadError === null && !loading) return null
  return <section data-memory-maintenance-notifications="" aria-label={t('memoryMaintenanceTitle')} style={sectionStyle}>
    <div style={sectionHeaderStyle}>
      <span style={sectionTitleStyle}>{t('memoryMaintenanceTitle')}</span>
      {activeQuestions.length > 0 && <span style={sectionCountStyle}>{t('memoryMaintenanceCount', { count: String(activeQuestions.length) })}</span>}
    </div>
    {loading && <span role="status" data-memory-maintenance-loading="" style={loadingStyle}>{t('memoryMaintenanceLoading')}</span>}
    {snapshot.loadError !== null && <div role="alert" data-memory-maintenance-load-error="">
      <span style={errorStyle}>{t('memoryMaintenanceLoadFailedDetail', { message: snapshot.loadError })}</span>
      <button type="button" style={retryStyle} onClick={() => { void controller.refresh() }}>{t('memoryMaintenanceRetry')}</button>
    </div>}
    {groups.map(group => <ProjectGroup key={group.projectKey} group={group} single={groups.length === 1} snapshot={snapshot} controller={controller} t={t} />)}
    {deferredQuestions.length > 0 && <details data-memory-maintenance-deferred="" style={deferredStyle}>
      <summary>{t('memoryMaintenanceDeferred', { count: String(deferredQuestions.length) })}</summary>
      {deferredQuestions.map(question => <div key={question.id} style={deferredItemStyle} data-memory-maintenance-deferred-question={question.id}>
        <span style={notificationMessageTextStyle}>{question.projectName} · {question.directoryName ?? question.prompt}</span>
        <button type="button" style={retryStyle} onClick={() => controller.restore(question.id)}>{t('memoryMaintenanceRestore')}</button>
      </div>)}
    </details>}
  </section>
}
