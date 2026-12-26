import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  DisclosureRow: (props: {
    icon: ReactNode
    title: string
    collapsedContent?: ReactNode
    children?: ReactNode
    open: boolean
    expandable: boolean
  }) => createElement('div', {
    'data-mock-disclosure': '',
    'data-open': String(props.open),
    'data-expandable': String(props.expandable),
  }, props.icon, props.title, props.collapsedContent, props.children),
  InspectButton: ({ label }: { label: string }) => createElement('button', null, label),
}))

import { BrainIcon } from '../src/client/memory/BrainIcon.tsx'
import { MEMORY_TOOL_VIEW_NAMES, MemoryToolRow } from '../src/client/memory/MemoryToolRow.tsx'
import { zh } from '../src/client/memory/locales.ts'

const t = (key: keyof typeof zh) => zh[key]
const noDisclosure = () => ({ expanded: false, setExpanded: () => undefined, toggle: () => undefined })
const args = (fields: Record<string, string>) => ({ text: (key: string) => fields[key], keys: () => Object.keys(fields) })

function startProps(toolName: string, fields: Record<string, string>) {
  return {
    toolName,
    phase: 'start',
    block: { phase: 'start', name: toolName, callId: 'call-1', args: args(fields), argsRaw: JSON.stringify(fields), subCalls: [] },
    useDisclosure: noDisclosure,
    t,
    inspect: undefined,
  } as never
}

describe('memory tool row', () => {
  it('uses the Lucide brain glyph and covers every memory tool name', () => {
    expect(MEMORY_TOOL_VIEW_NAMES).toContain('memory_research')
    expect(MEMORY_TOOL_VIEW_NAMES).toContain('memory_projects')
    expect(MEMORY_TOOL_VIEW_NAMES).toContain('memory_register_projects')
    const icon = renderToStaticMarkup(createElement(BrainIcon, { size: 14 }))
    expect(icon).toContain('viewBox="0 0 24 24"')
    expect(icon).toContain('data-memory-brain-icon')
    expect(icon.match(/<path /g)).toHaveLength(8)

    for (const toolName of MEMORY_TOOL_VIEW_NAMES) {
      const html = renderToStaticMarkup(createElement(MemoryToolRow, startProps(toolName, { query: '蓝色' })))
      expect(html).toContain('data-memory-brain-icon')
      expect(html).toContain('data-tool="' + toolName + '"')
    }
  })

  it('shows the memory summary and the recorded input and output when opened', () => {
    const html = renderToStaticMarkup(createElement(MemoryToolRow, {
      toolName: 'memory_search',
      phase: 'result',
      block: {
        kind: 'tool-result', name: 'memory_search', callId: 'call-2', args: args({ query: '蓝色' }),
        call: { name: 'memory_search', argsRaw: '{"query":"蓝色"}' },
        content: [{ type: 'text', text: '找到 1 条记忆' }], isError: false, subCalls: [],
      },
      useDisclosure: () => ({ expanded: true, setExpanded: () => undefined, toggle: () => undefined }),
      t, inspect: undefined,
    } as never))
    expect(html).toContain('搜索记忆')
    expect(html).toContain('蓝色')
    expect(html).toContain('data-memory-tool-input')
    expect(html).toContain('data-memory-tool-output')
    expect(html).toContain('找到 1 条记忆')
    expect(html).toContain('data-state="ok"')
  })
})
