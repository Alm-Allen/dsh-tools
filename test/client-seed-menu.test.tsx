import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  IconInfoOutlineRegular: () => null,
  Switch: ({ checked }: { checked: boolean }) => createElement('span', { 'data-seed-switch': '', 'data-checked': String(checked) }),
  Tooltip: () => null,
}))

import { SeedMenuSwitch } from '../src/client/seed/SeedMenuSwitch.tsx'

describe('seed model menu switch', () => {
  it('shows loading instead of a false switch before the first state read', () => {
    const markup = renderToStaticMarkup(createElement(SeedMenuSwitch, {
      t: (key: string) => key,
      sessionId: 'pending-seed-session',
      locked: false,
    } as never))
    expect(markup).toContain('seedLoading')
    expect(markup).toContain('aria-busy="true"')
    expect(markup).not.toContain('data-seed-switch')
  })
})
