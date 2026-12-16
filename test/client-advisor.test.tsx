import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconCheckOutlineRegular: () => null,
  IconChevronRightOutlineRegular: () => null,
  Input: () => null,
  SegmentedControl: () => null,
  Switch: () => null,
}))

import {
  AdvisorMenuSummary,
  AdvisorMenuPane,
  type AdvisorApi,
  type AdvisorDirectoryStore,
} from '../src/client/advisor/AdvisorMenuOption.tsx'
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
  })
})
