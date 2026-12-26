import type { CSSProperties, ReactNode } from 'react'
import { DisclosureRow, InspectButton } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { BrainIcon } from './BrainIcon.tsx'
import type { MemoryLocaleKey } from './locales.ts'

export const MEMORY_TOOL_VIEW_NAMES = [
  'memory_projects', 'memory_register_projects', 'memory_write', 'memory_read', 'memory_update', 'memory_delete',
  'memory_list', 'memory_research', 'memory_search', 'memory_vector_search', 'work_history_write',
] as const

type MemoryToolState = 'preparing' | 'running' | 'ok' | 'error' | 'stopped'
type MemoryToolRowProps = ToolCallViewProps & PropsLocale<'dsh-tools-memory'>

const TITLE_KEYS: Readonly<Record<string, MemoryLocaleKey>> = {
  memory_projects: 'toolTitleProjects',
  memory_register_projects: 'toolTitleRegisterProjects',
  memory_write: 'toolTitleWrite',
  memory_read: 'toolTitleRead',
  memory_update: 'toolTitleUpdate',
  memory_delete: 'toolTitleDelete',
  memory_list: 'toolTitleList',
  memory_research: 'toolTitleResearch',
  memory_search: 'toolTitleSearch',
  memory_vector_search: 'toolTitleVectorSearch',
  work_history_write: 'toolTitleWorkHistory',
}

const SUMMARY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  memory_projects: [],
  memory_register_projects: ['projects'],
  memory_write: ['sentence'],
  memory_read: ['id'],
  memory_update: ['id'],
  memory_delete: ['id'],
  memory_list: ['kind', 'tag'],
  memory_research: ['query'],
  memory_search: ['query'],
  memory_vector_search: ['query'],
  work_history_write: ['content'],
}

const visuallyHiddenStyle: CSSProperties = {
  position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap',
}
const detailsStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, margin: '4px 0 4px 4px' }
const sectionLabelStyle: CSSProperties = { color: 'var(--dsw-alias-label-caption)', fontSize: 11, lineHeight: '16px' }
const preStyle: CSSProperties = {
  margin: 0, padding: '8px 10px', maxHeight: 260, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
  border: '0.5px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-lg)',
  background: 'var(--dsw-alias-markdown-code-block)', color: 'var(--dsw-alias-label-secondary)',
  font: 'var(--dsw-font-markdown-code-block-small)',
}

function firstLine(text: string): string {
  const newline = text.indexOf('\n')
  return newline === -1 ? text : text.slice(0, newline)
}

function memorySummary(block: ToolCallViewProps['block'], toolName: string): string {
  for (const key of SUMMARY_FIELDS[toolName] ?? []) {
    const value = block.args.text(key)
    if (value !== undefined && value !== '') return firstLine(value)
  }
  for (const key of block.args.keys()) {
    const value = block.args.text(key)
    if (value !== undefined && value !== '') return firstLine(value)
  }
  return ''
}

function resultText(block: ToolCallViewProps['block']): string | null {
  if (!('kind' in block)) return null
  const parts: string[] = []
  for (const item of block.content) parts.push(item.type === 'text' ? item.text : JSON.stringify(item, null, 2))
  if (parts.length === 0 && block.error !== undefined) parts.push(`${block.error.name}: ${block.error.code}`)
  return parts.join('\n') || null
}

function argsRawOf(block: ToolCallViewProps['block']): string | null {
  if ('kind' in block) return block.call?.argsRaw ?? null
  return block.phase === 'start' ? block.argsRaw : null
}

function stateOf(block: ToolCallViewProps['block']): MemoryToolState {
  if (!('kind' in block)) return block.phase === 'preparing' ? 'preparing' : 'running'
  if (block.error?.code === 'interrupted') return 'stopped'
  if (block.isError) return 'error'
  return 'ok'
}

function stateLabel(state: MemoryToolState, t: MemoryToolRowProps['t']): string | null {
  switch (state) {
    case 'preparing': return t('toolStatePreparing')
    case 'running': return t('toolStateRunning')
    case 'error': return t('toolStateFailed')
    case 'stopped': return t('toolStateStopped')
    default: return null
  }
}

/** A memory tool call: the same compact disclosure as a generic tool row, with a brain leading icon. */
export function MemoryToolRow(props: MemoryToolRowProps): ReactNode {
  const { expanded, toggle } = props.useDisclosure()
  const state = stateOf(props.block)
  const output = resultText(props.block)
  const bodyRaw = argsRawOf(props.block)
  const expandable = state !== 'preparing' && (bodyRaw !== null || output !== null)
  const open = expanded && expandable
  const summary = memorySummary(props.block, props.toolName)
  const status = stateLabel(state, props.t)

  return (
    <div data-memory-tool-row="" data-tool={props.toolName} data-state={state}>
      {status !== null && <span style={visuallyHiddenStyle}>{status}</span>}
      <DisclosureRow
        icon={<BrainIcon size={14} />}
        title={props.t(TITLE_KEYS[props.toolName] ?? 'toolTitleMemory')}
        running={state === 'preparing' || state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={summary === '' ? null : (
          <>
            <span aria-hidden="true" style={{ margin: '0 8px' }}>·</span>
            <span>{summary}</span>
          </>
        )}
      >
        <div style={detailsStyle}>
          {bodyRaw !== null && <section>
            <div style={sectionLabelStyle}>{props.t('toolInput')}</div>
            <pre style={preStyle} data-memory-tool-input="">{bodyRaw}</pre>
          </section>}
          {output !== null && <section>
            <div style={sectionLabelStyle}>{props.t('toolOutput')}</div>
            <pre style={preStyle} data-memory-tool-output="">{output}</pre>
          </section>}
          {props.inspect !== undefined && <InspectButton label={props.t('toolInspect')} onClick={props.inspect} />}
        </div>
      </DisclosureRow>
    </div>
  )
}
