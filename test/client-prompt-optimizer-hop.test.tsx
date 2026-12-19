import { createElement, type CSSProperties, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ useStateCalls: 0 }))

vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useLayoutEffect: react.useEffect,
    useState: (initial: unknown) => [state.useStateCalls++ === 0 ? true : initial, () => undefined],
  }
})
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, disabled, size, style, ...props }: { children: ReactNode; disabled: boolean; size: string; style: CSSProperties } & Record<string, unknown>) =>
    createElement('button', { ...props, disabled, 'data-size': size, style }, children),
  Tooltip: ({ children }: { children: ReactNode }) => children,
  IconSparkleRegular: ({ size }: { size: number }) => createElement('svg', { 'data-regular-star': size }),
  IconLoadingOutlineRegular: () => createElement('svg', { 'data-loading-ring': 'true' }),
  Toast: () => null,
}))

import { PromptOptimizer } from '../src/client/prompt-optimizer/PromptOptimizer.tsx'

describe('optimizer pending state', () => {
  beforeEach(() => { state.useStateCalls = 0 })

  it('renders three hopping stars instead of the static loading ring while busy', () => {
    const html = renderToStaticMarkup(createElement(PromptOptimizer, {
      sessionId: 'test', inputActions: {}, useInput: () => ({ draft: 'text', phase: 'plain', occurrences: [] }), t: (key: string) => key,
    } as never))
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('data-optimizer-hop="main"')
    expect(html).toContain('data-optimizer-hop="top"')
    expect(html).toContain('data-optimizer-hop="bottom"')
    expect(html).toContain('dsh-tools-optimizer-hop__star')
    expect(html.match(/<feDisplacementMap /g)).toHaveLength(2)
    expect(html).toContain('scale="12"')
    expect(html).toContain('color-interpolation-filters="sRGB"')
    expect(html).not.toContain('data-loading-ring')
  })
})
