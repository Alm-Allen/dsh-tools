import type { CSSProperties, ReactNode } from 'react'
import { IconChevronDownOutlineRegular, IconInfoOutlineRegular, Tag, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'

export function LabelInfo({ text, label }: { readonly text: string; readonly label: string }): React.JSX.Element {
  return (
    <Tooltip label={text} side="top" delayMs={200} maxWidth={320} portal openOnClick>
      <button type="button" aria-label={label} style={infoButtonStyle}>
        <IconInfoOutlineRegular size={13} aria-hidden="true" />
      </button>
    </Tooltip>
  )
}

export function SettingsGroup({ title, hint, aside, children, pad = true }: {
  readonly title: string
  readonly hint?: string
  readonly aside?: ReactNode
  readonly children: ReactNode
  readonly pad?: boolean
}): React.JSX.Element {
  return (
    <section style={groupStyle}>
      <div style={groupHeadStyle}>
        <h3 style={groupTitleStyle}>
          <span>{title}</span>
          {hint !== undefined && hint !== '' && <LabelInfo text={hint} label={title} />}
        </h3>
        {aside !== undefined && <div style={asideStyle}>{aside}</div>}
      </div>
      <div style={pad ? cardStyle : { ...cardStyle, padding: 0 }}>{children}</div>
    </section>
  )
}

export function isFieldOverridden(user: unknown, fields: readonly string[]): boolean {
  if (user === null || typeof user !== 'object') return false
  return fields.some(field => Object.hasOwn(user, field))
}

/** DSH 原生设置行：左标题 + 说明/覆盖操作，右原生控件；分隔线由所在卡片统一处理 */
export function SettingsRow({ label, hint, meta, status, overridden = false, overriddenLabel, resetLabel, resetAriaLabel, onReset, resetDisabled, info, infoLabel, disabled, children, last = false }: {
  readonly label: string
  readonly hint?: string
  readonly meta?: string
  readonly status?: ReactNode
  readonly overridden?: boolean
  readonly overriddenLabel?: string
  readonly resetLabel?: string
  readonly resetAriaLabel?: string
  readonly onReset?: () => void
  readonly resetDisabled?: boolean
  readonly info?: string
  readonly infoLabel?: string
  readonly disabled?: boolean
  readonly children?: ReactNode
  readonly last?: boolean
}): React.JSX.Element {
  const rowStyle: CSSProperties = {
    alignItems: 'center',
    borderBottom: last ? undefined : '0.5px solid var(--dsw-alias-border-l2)',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '10px 20px',
    justifyContent: 'space-between',
    minHeight: 58,
    padding: '14px 0',
  }
  return (
    <div style={rowStyle}>
      <div style={copyStyle}>
        <div style={titleRowStyle}>
          <span style={titleStyle}>{label}</span>
          {info !== undefined && info !== '' && <LabelInfo text={info} label={infoLabel ?? label} />}
          {overridden && <>
            <Tag tone="neutral">{overriddenLabel}</Tag>
            {resetLabel !== undefined && onReset !== undefined && (
              <button type="button" disabled={resetDisabled || disabled} onClick={onReset} aria-label={resetAriaLabel ?? resetLabel} style={resetStyle}>
                {resetLabel}
              </button>
            )}
          </>}
        </div>
        {hint !== undefined && hint !== '' && <span style={hintStyle}>{hint}</span>}
        {meta !== undefined && meta !== '' && <span style={metaStyle}>{meta}</span>}
        {status}
      </div>
      {children !== undefined && <div style={controlStyle}>{children}</div>}
    </div>
  )
}

export function SelectorTrigger({ label, open, disabled, ariaLabel, onClick, leading }: {
  readonly label: string
  readonly open: boolean
  readonly disabled?: boolean
  readonly ariaLabel: string
  readonly onClick: () => void
  readonly leading?: ReactNode
}): React.JSX.Element {
  return (
    <button type="button" aria-haspopup="menu" aria-expanded={open}
      aria-label={ariaLabel} title={label} disabled={disabled} onClick={onClick} style={selectorStyle}>
      <span style={{ alignItems: 'center', display: 'flex', gap: 8, minWidth: 0 }}>
        {leading}
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
      </span>
      <span style={{ alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)', display: 'inline-flex', flex: 'none' }}>
        <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
      </span>
    </button>
  )
}

const infoButtonStyle: CSSProperties = {
  alignItems: 'center', background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)',
  color: 'var(--dsw-alias-label-tertiary)', cursor: 'help', display: 'inline-flex', flex: 'none',
  height: 20, justifyContent: 'center', padding: 0, width: 20,
}
const groupStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }
const groupHeadStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 12px', justifyContent: 'space-between', minHeight: 24 }
const groupTitleStyle: CSSProperties = { alignItems: 'center', color: 'var(--dsw-alias-label-primary)', display: 'inline-flex', fontSize: 13, fontWeight: 500, gap: 6, lineHeight: '22px', margin: 0 }
const asideStyle: CSSProperties = { alignItems: 'center', display: 'flex', gap: 6 }
const cardStyle: CSSProperties = {
  background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2))',
  border: '0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2))',
  borderRadius: 'var(--dsw-radius-xl)', minWidth: 0, padding: '0 16px',
}
const copyStyle: CSSProperties = { display: 'flex', flex: '1 1 200px', flexDirection: 'column', gap: 3, minWidth: 0 }
const titleRowStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '4px 6px', minWidth: 0 }
const titleStyle: CSSProperties = { color: 'var(--dsw-alias-label-primary)', fontSize: 14, fontWeight: 400, lineHeight: '22px' }
const hintStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' }
const metaStyle: CSSProperties = { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', overflowWrap: 'anywhere' }
const resetStyle: CSSProperties = {
  background: 'transparent', border: 0, borderRadius: 'var(--dsw-radius-sm)', color: 'var(--dsw-alias-label-tertiary)',
  cursor: 'pointer', font: 'inherit', fontSize: 12, lineHeight: '18px', padding: '1px 6px',
}
const controlStyle: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end', maxWidth: '100%', minWidth: 0 }
const selectorStyle: CSSProperties = {
  alignItems: 'center', background: 'var(--dsw-alias-bg-module-platform)', border: 0, borderRadius: 'var(--dsw-radius-md)',
  color: 'var(--dsw-alias-label-primary)', cursor: 'pointer', display: 'inline-flex', font: 'inherit', fontSize: 13,
  gap: 12, height: 36, justifyContent: 'space-between', lineHeight: '20px', maxWidth: 'min(320px, 100%)', minWidth: 120,
  overflow: 'hidden', padding: '0 12px', textAlign: 'left',
}
