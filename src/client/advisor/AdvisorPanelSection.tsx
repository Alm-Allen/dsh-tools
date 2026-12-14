import { useEffect, useState, type CSSProperties } from 'react'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AdvisorFocus, AdvisorStateDto } from '../../shared/advisor-contracts.ts'
import { advisorApi } from './AdvisorMenuOption.tsx'
import type { AdvisorLocaleKey } from './locales.ts'

type Translate = (key: AdvisorLocaleKey, params?: Record<string, string>) => string

export interface AdvisorPanelProps {
  sessionId: string
  t: Translate
}

const panelStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-primary)',
  display: 'flex',
  flexDirection: 'column',
  fontSize: 12,
  gap: 6,
  lineHeight: '18px',
  minWidth: 0,
  padding: '2px 0 4px',
}

const statusStyle: CSSProperties = {
  alignItems: 'center',
  display: 'flex',
  gap: 6,
  minWidth: 0,
}

const iconStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-secondary)',
  display: 'inline-flex',
  flex: 'none',
}

const statusTextStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const modelStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  marginInlineStart: 'auto',
  maxWidth: 128,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const hintStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  margin: 0,
  overflowWrap: 'anywhere',
}

const activeStyle: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2)',
  borderRadius: 'var(--dsw-radius-sm)',
  color: 'var(--dsw-alias-label-secondary)',
  margin: 0,
  overflowWrap: 'anywhere',
  padding: '5px 7px',
}

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
}

const recordStyle: CSSProperties = {
  alignItems: 'center',
  background: 'transparent',
  border: 0,
  borderRadius: 'var(--dsw-radius-sm)',
  color: 'inherit',
  cursor: 'pointer',
  display: 'flex',
  fontFamily: 'inherit',
  fontSize: 12,
  gap: 6,
  lineHeight: '18px',
  minHeight: 30,
  padding: '2px 4px',
  textAlign: 'start',
  width: '100%',
}

const recordMainStyle: CSSProperties = {
  display: 'flex',
  flex: 1,
  flexDirection: 'column',
  minWidth: 0,
}

const recordQuestionStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const recordMetaStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
  lineHeight: '16px',
}

const chevronStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  display: 'inline-flex',
  flex: 'none',
}

const detailsStyle: CSSProperties = {
  borderInlineStart: '1px solid var(--dsw-alias-border-l2)',
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  marginBlock: 2,
  marginInlineStart: 7,
  minWidth: 0,
  paddingInlineStart: 9,
}

const labelStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 11,
  lineHeight: '16px',
  margin: 0,
}

const textStyle: CSSProperties = {
  margin: 0,
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-wrap',
}

const adviceStyle: CSSProperties = {
  ...textStyle,
  maxHeight: 220,
  overflow: 'auto',
}

function formatTime(value: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(value))
}

function totalTokens(usage: AdvisorStateDto['usage'] | undefined): number {
  if (usage === undefined) return 0
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
}

function focusKey(focus: AdvisorFocus | undefined): AdvisorLocaleKey {
  switch (focus) {
    case 'plan': return 'focus.plan'
    case 'stuck': return 'focus.stuck'
    case 'direction': return 'focus.direction'
    case 'completion': return 'focus.completion'
    default: return 'focus.other'
  }
}

function resultStatusKey(status: string): AdvisorLocaleKey {
  switch (status) {
    case 'ok': return 'panel.done'
    case 'truncated': return 'panel.truncated'
    case 'declined': return 'panel.declined'
    case 'empty-output': return 'panel.emptyOutput'
    case 'cancelled': return 'panel.cancelled'
    case 'budget-exhausted': return 'panel.budgetExhausted'
    default: return 'panel.failed'
  }
}

function useAdvisorState(sessionId: string): { state: AdvisorStateDto | null; failed: boolean } {
  const [state, setState] = useState<AdvisorStateDto | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    let reading = false
    const tick = (): void => {
      if (reading) return
      reading = true
      void advisorApi.read(sessionId).then((next) => {
        if (!cancelled) {
          setState(next)
          setFailed(false)
        }
      }, () => {
        if (!cancelled) setFailed(true)
      }).finally(() => { reading = false })
    }
    tick()
    const timer = setInterval(tick, 2_500)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [sessionId])
  return { state, failed }
}

/** A compact robot glyph matching DSH's subagent icon while the old primitives package lacks it. */
export function AdvisorRobotIcon({ size = 16 }: { size?: number }): React.JSX.Element {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
    <rect x="2.6" y="3.35" width="7.6" height="5.4" rx="1.8"/>
    <path d="M6.4 3.35V1.85"/>
    <circle cx="5.05" cy="6.05" r="0.65" fill="currentColor"/>
    <circle cx="7.75" cy="6.05" r="0.65" fill="currentColor"/>
    <path d="M2.15 13.85c0-2.4 1.85-3.4 4.25-3.4s4.25 1 4.25 3.4"/>
    <path d="M11.95 4.45h.2c.75 0 1.25.5 1.25 1.25v1.8c0 .75-.5 1.25-1.25 1.25h-.2"/>
    <path d="M11.9 10.95c1.15.35 1.9 1.25 1.95 2.9"/>
  </svg>
}

/**
 * Session-panel block for the advisor. It shows the live state of the current
 * conversation and keeps the recent consultations expandable in place; the
 * advisor is a model request rather than a DSH Session, so there is no session
 * to navigate to.
 */
export function AdvisorPanelSection({ sessionId, t }: AdvisorPanelProps): React.JSX.Element | null {
  const { state, failed } = useAdvisorState(sessionId)
  const [expanded, setExpanded] = useState<string | null>(null)
  const consultations = state?.consultations ?? []
  const active = state?.activeConsultation ?? null
  const selection = state?.selection ?? null
  const total = totalTokens(state?.usage)

  if (state === null) {
    return failed ? <p style={hintStyle}>{t('panel.unavailable')}</p> : null
  }
  if (!state.enabled) return null

  const status = active !== null
    ? t('panel.running')
    : selection === null ? t('panel.noModel') : t('panel.idle')
  return <div style={panelStyle} data-dsh-tools-advisor="">
    <div style={statusStyle}>
      <span style={iconStyle}><AdvisorRobotIcon size={16}/></span>
      <span style={statusTextStyle} title={status}>{status}</span>
      <span style={modelStyle} title={selection?.model ?? t('none')}>{selection?.model ?? t('none')}</span>
    </div>
    {active !== null && <p style={activeStyle}>{active.question}</p>}
    {active === null && selection === null && <p style={hintStyle}>{t('panel.chooseModel')}</p>}
    {consultations.length === 0 && active === null && <p style={hintStyle}>{t('panel.empty')}</p>}
    {consultations.length > 0 && <div style={listStyle}>
      {consultations.map((record) => {
        const open = expanded === record.id
        return <div key={record.id}>
          <button type="button" style={recordStyle} aria-expanded={open}
            onClick={() => { setExpanded(open ? null : record.id) }}>
            <span style={recordMainStyle}>
              <span style={recordQuestionStyle} title={record.question}>{record.question || t('panel.question')}</span>
              <span style={recordMetaStyle}>
                {formatTime(record.finishedAt)} · {t(resultStatusKey(record.status))}
              </span>
            </span>
            <span style={{ ...chevronStyle, transform: open ? 'rotate(90deg)' : undefined }}>
              <IconChevronRightOutlineRegular size={12}/>
            </span>
          </button>
          {open && <div style={detailsStyle}>
            <p style={labelStyle}>{t('panel.meta', {
              model: record.advisor?.model ?? t('none'),
              tokens: String((record.usage?.inputTokens ?? 0) + (record.usage?.outputTokens ?? 0)),
            })}</p>
            <p style={labelStyle}>{t('panel.focus', { focus: t(focusKey(record.focus)) })}</p>
            <p style={labelStyle}>{t('panel.question')}</p>
            <p style={textStyle}>{record.question}</p>
            <p style={labelStyle}>{t('panel.advice')}</p>
            <p style={adviceStyle}>{record.advice || record.detail || t('panel.emptyAdvice')}</p>
            {record.advice !== '' && record.detail !== undefined && <p style={hintStyle}>{record.detail}</p>}
          </div>}
        </div>
      })}
    </div>}
    {total > 0 && <p style={hintStyle}>{t('panel.total', { tokens: String(total) })}</p>}
  </div>
}
