import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => createElement('button', rest, children),
  Checkbox: ({ label }: { label: string }) => createElement('label', null, label),
  Input: (props: Record<string, unknown>) => createElement('input', props),
  Modal: ({ children }: { children?: ReactNode }) => children ?? null,
  Tag: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
}))

import { MemoryTransferPanel } from '../src/client/memory/MemoryTransferPanel.tsx'
import { zh } from '../src/client/memory/locales.ts'

const t = (key: keyof typeof zh) => zh[key]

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
  })

  it('disables export and directory actions when there are no local projects', () => {
    const html = renderToStaticMarkup(createElement(MemoryTransferPanel, {
      t, projects: [], onSuccess: () => undefined, onChanged: () => undefined,
    }))
    expect(html.match(/<button[^>]*disabled/g)?.length).toBe(2)
    expect(html).toContain('导入备份')
  })
})
