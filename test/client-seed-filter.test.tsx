import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: () => null,
  Checkbox: () => null,
  Input: () => null,
  Switch: () => null,
}))

import { SeedModelFilterSettings } from '../src/client/seed/SeedModelFilterSettings.tsx'

describe('seed model filter page', () => {
  it('renders the filter page loading state and stays out of summary views', () => {
    const t = (key: string) => key
    const page = renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'page', t }))
    expect(page).toContain('filterTitle')
    expect(page).toContain('filterIntro')
    expect(page).toContain('filterNote')
    expect(page).toContain('filterLoading')
    expect(page).toContain('seedDefaultLabel')
    expect(page).toContain('advisorDefaultLabel')
    expect(page).toContain('readmeHideLabel')
    expect(renderToStaticMarkup(createElement(SeedModelFilterSettings, { view: 'summary', t }))).toBe('')
  })
})
