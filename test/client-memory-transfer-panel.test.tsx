import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => createElement('button', rest, children),
  Checkbox: ({ label }: { label: string }) => createElement('label', null, label),
  Input: (props: Record<string, unknown>) => createElement('input', props),
  Modal: ({ children }: { children?: ReactNode }) => children ?? null,
  Tag: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  IconInfoOutlineRegular: () => null,
  Tooltip: vi.fn(({ children }: { children?: ReactNode }) => children ?? null),
}))

import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { MemoryTransferPanel } from '../src/client/memory/MemoryTransferPanel.tsx'
import { zh } from '../src/client/memory/locales.ts'

const t = (key: keyof typeof zh, params?: Record<string, string>) => zh[key].replace('{count}', params?.count ?? '')

describe('memory transfer panel', () => {
  it('renders export, import and directory actions on the project memory page', () => {
    const html = renderToStaticMarkup(createElement(MemoryTransferPanel, {
      t,
      projects: [{ projectKey: 'a'.repeat(64), projectId: '11111111-1111-4111-8111-111111111111', rootPath: 'E:\\mem', count: 2, updatedAt: 1 }],
      onSuccess: () => undefined,
      onChanged: () => undefined,
    }))
    expect(html).toContain('data-memory-transfer')
    expect(html).toContain('备份与迁移')
    expect(html).toContain('导出备份')
    expect(html).toContain('导入备份')
    expect(html).toContain('目录关联与副本')
    expect(html).toContain('repeat(auto-fit, minmax(min(100%, 280px), 1fr))')
    expect(html.match(/type="password"/g)).toHaveLength(2)
    expect(html).toContain('设置导出口令（至少 8 位）')
    expect(html).toContain('输入导出口令')
    expect(html).toContain('accept=".dshmem"')
    expect(html).not.toContain(zh.transferDescription)
    expect(html).not.toContain(zh.transferDirectoryHint)
    expect(vi.mocked(Tooltip).mock.calls.map(([props]) => props.label)).toEqual([
      `${zh.transferDescription}\n${zh.transferDirectoryHint}`, zh.transferExportHint, zh.transferImportDescription,
    ])
  })

  it('disables export and directory actions when there are no local projects', () => {
    const html = renderToStaticMarkup(createElement(MemoryTransferPanel, {
      t, projects: [], onSuccess: () => undefined, onChanged: () => undefined,
    }))
    expect(html).toMatch(/<button[^>]*disabled[^>]*>目录关联与副本/)
    expect(html).toMatch(/<button[^>]*disabled[^>]*>导出</)
    expect(html).toMatch(/<input[^>]*设置导出口令[^>]*disabled/)
    expect(html).not.toMatch(/<input[^>]*输入导出口令[^>]*disabled/)
    expect(html).toContain('导入备份')
  })
})
