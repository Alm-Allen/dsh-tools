import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: 'button',
  IconCheckOutlineRegular: () => '✓',
  IconChevronRightOutlineRegular: () => '›',
  Input: () => null,
  StateDot: () => '…',
  Switch: () => null,
}))

import {
  AdvisorMenuContent,
  AdvisorMenuSummary,
  AdvisorMenuPane,
  type AdvisorApi,
  type AdvisorDirectoryStore,
} from '../src/client/advisor/AdvisorMenuOption.tsx'
import { zh } from '../src/client/advisor/locales.ts'
import type { AdvisorStateDto } from '../src/shared/advisor-contracts.ts'

const pendingApi: AdvisorApi = {
  read: () => new Promise<AdvisorStateDto>(() => undefined),
  write: () => new Promise<AdvisorStateDto>(() => undefined),
}

const directory: AdvisorDirectoryStore = {
  subscribe: () => () => undefined,
  getSnapshot: () => ({}) as never,
}

describe('advisor model menu summary', () => {
  it('keeps the row mounted while the first state read is pending', () => {
    const markup = renderToStaticMarkup(createElement(AdvisorMenuSummary, {
      sessionId: 'session-a',
      directory,
      load: () => undefined,
      locked: false,
      reportFailure: () => undefined,
      t: (key) => key,
      openPane: () => undefined,
      api: pendingApi,
    }))
    expect(markup).toContain('data-model-menu-pane="advisor"')
    expect(markup).toContain('loadingSummary')
    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('disabled=""')
  })
})

describe('advisor model menu detail pane', () => {
  it('provides its own unoutlined focus target for the native detail pane', () => {
    const markup = renderToStaticMarkup(createElement(AdvisorMenuPane, {
      sessionId: 'session-pane-test',
      directory,
      load: () => undefined,
      locked: false,
      dismiss: () => undefined,
      reportFailure: () => undefined,
      t: (key) => key,
      api: pendingApi,
    }))
    expect(markup).toContain('tabindex="-1"')
    expect(markup).toContain('outline:none')
    expect(markup).not.toMatch(/overflow:auto|max-height/)
  })
})

describe('advisor reasoning effort', () => {
  const selection = { provider: 'test', model: 'advisor' }
  const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].map(id => ({ id, name: id }))
  const props: ComponentProps<typeof AdvisorMenuContent> = {
    state: { enabled: true, selection },
    directory: {
      status: 'ready', pending: null, error: null, failures: [], routable: true, retainedEffort: 'minimal',
      current: { provider: 'test', model: 'main', reasoningEffort: 'minimal' },
      groups: [{ id: 'test', name: 'Provider', models: [
        { id: 'advisor', name: 'Advisor model', reasoning: { efforts, defaultEffort: 'xhigh' } },
        { id: 'other', name: 'Other model', reasoning: { efforts } },
        ...Array.from({ length: 20 }, (_, i) => ({ id: String(i), name: `Model ${i}` })),
      ] }],
    },
    locked: false, saving: null, update: vi.fn(), dismiss: vi.fn(), effortOpen: false, setEffortOpen: vi.fn(),
    t: key => zh[key],
  }

  it('leaves scrolling to the DSH card and shows the advisor value below the long model list', () => {
    const html = renderToStaticMarkup(createElement(AdvisorMenuContent, props))
    expect(html).toContain('不含思考。顾问单独计费。')
    expect(html).not.toMatch(/overflow:auto|overscroll-behavior|max-height|menuitemradio/)
    expect(html).toMatch(/Model 19.*aria-haspopup="menu".*推理等级.*xhigh.*›/)
  })

  it('replaces the overview with one checked radio row and marks only the pending target', () => {
    const html = renderToStaticMarkup(createElement(AdvisorMenuContent, {
      ...props, effortOpen: true,
      state: { enabled: true, selection: { ...selection, reasoningEffort: 'high' } },
      saving: { selection: { ...selection, reasoningEffort: 'low' } },
    }))
    expect(html).not.toContain('Advisor model')
    expect(html).toContain('role="menu" aria-label="推理等级"')
    const rows = html.match(/<button .*?<\/button>/g) ?? []
    expect(rows).toHaveLength(6)
    expect(rows.every(row => row.includes('role="menuitemradio"') && row.includes('disabled'))).toBe(true)
    expect(rows.filter(row => row.includes('aria-checked="true"'))).toEqual([expect.stringMatching(/>high<.*✓/)])
    expect(rows.filter(row => row.includes('…'))).toEqual([expect.stringContaining('>low<')])
  })

  it('offers the provider default only when no explicit default exists and hides unsupported reasoning', () => {
    const html = renderToStaticMarkup(createElement(AdvisorMenuContent, {
      ...props, effortOpen: true, state: { enabled: true, selection: { ...selection, model: 'other' } },
    }))
    expect(html).toMatch(/aria-checked="true".*模型默认.*✓/)
    const unsupported = renderToStaticMarkup(createElement(AdvisorMenuContent, {
      ...props, state: { enabled: true, selection: { ...selection, model: '0' } },
    }))
    expect(unsupported).not.toContain('推理等级')
  })
})
