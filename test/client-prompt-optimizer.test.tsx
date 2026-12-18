import { createElement, type CSSProperties, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useLayoutEffect: react.useEffect }
})
vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, disabled, size, style }: { children: ReactNode; disabled: boolean; size: string; style: CSSProperties }) =>
    createElement('button', { disabled, 'data-size': size, style }, children),
  Tooltip: ({ children }: { children: ReactNode }) => children,
  IconSparkleRegular: ({ size }: { size: number }) => createElement('svg', { 'data-regular-star': size }),
  IconLoadingOutlineRegular: () => null,
  Toast: () => null,
}))

import { OptimizerSparkle, PromptOptimizer } from '../src/client/prompt-optimizer/PromptOptimizer.tsx'

function renderButton(draft: string, phase = 'plain') {
  return createElement(PromptOptimizer, {
    sessionId: 'test', inputActions: {}, useInput: () => ({ draft, phase, occurrences: [] }), t: (key: string) => key,
  } as never)
}

describe('optimizer button', () => {
  it('keeps the original 20px stars untransformed inside the microphone-sized hover target', () => {
    for (const draft of ['', 'text']) {
      const html = renderToStaticMarkup(renderButton(draft))
      expect(html).toContain('data-size="sm"')
      expect(html).toContain('style="width:28px;padding:0"')
      expect(html).not.toContain('transform')
      expect(html).toContain('data-regular-star="20"')
    }
  })

  it('uses the same thin stars after the model and only colors an editable draft', () => {
    for (const button of [renderButton(' '), renderButton('pending', 'sending')]) {
      const html = renderToStaticMarkup(button)
      expect(html).toContain('order:1')
      expect(html).toContain('disabled')
      expect(html).not.toContain('linearGradient')
    }
    const html = renderToStaticMarkup(createElement('div', null, renderButton('one'), renderButton('two')))
    expect(html).not.toContain('disabled')
    expect(html.match(/viewBox="0 0 20 20"/g)).toHaveLength(2)
    expect(html).toContain('x1="0%" y1="85%" x2="100%" y2="15%"')
    const gradients = [...html.matchAll(/<linearGradient id="([^"]+)"/g)].map(match => match[1])
    expect(new Set(gradients).size).toBe(2)
    for (const id of gradients) expect(html).toContain(`fill="url(#${id})"`)
  })
})


describe('optimizer hop animation', () => {
  function renderHop() {
    return renderToStaticMarkup(createElement(OptimizerSparkle, { active: true, hopping: true }))
  }

  it('uses three independently animated star paths instead of the static loading ring', () => {
    const html = renderHop()
    expect(html.match(/data-optimizer-hop=/g)).toHaveLength(3)
    expect(html).toContain('data-optimizer-hop="main"')
    expect(html).toContain('data-optimizer-hop="top"')
    expect(html).toContain('data-optimizer-hop="bottom"')
    expect(html).toContain('dsh-tools-optimizer-hop__star dsh-tools-optimizer-hop__main')
    expect(html).not.toContain('data-icon')
  })

  it('staggers the main, top and bottom stars with a reduced-motion fallback', () => {
    const html = renderHop()
    expect(html).toContain('animation: dsh-tools-optimizer-hop 1.6s cubic-bezier(.34, 0, .24, 1) infinite both')
    expect(html).toContain('--hop-lift: -2.5px')
    expect(html).toContain('animation-delay: 0ms')
    expect(html).toContain('animation-delay: 140ms')
    expect(html).toContain('animation-delay: 280ms')
    expect(html).toContain('@media (prefers-reduced-motion: reduce)')
    expect(html).toContain('.dsh-tools-optimizer-hop__star { animation: none; }')
  })
})
