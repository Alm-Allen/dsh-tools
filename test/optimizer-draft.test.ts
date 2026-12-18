import { describe, expect, it } from 'vitest'
import { applyRewrite, editableDraft } from '../src/client/prompt-optimizer/draft.ts'
import type { TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'

describe('composer prompt optimization', () => {
  it('replaces only the body and undoes it with a new guarded span', () => {
    const part = editableDraft({
      draft: '@file  fix this\n@chat', draftRev: 3,
      occurrences: [{ offset: 0, length: 5 }, { offset: 16, length: 5 }] as never,
    })!
    expect(part).toEqual({ text: 'fix this', span: { draftRev: 3, start: 3, end: 11 } })
    let current = '\uFFFC  fix this\n\uFFFC'
    let rev = 3
    const actions = {
      captureInsertion: () => ({ draftRev: rev, start: 0, end: 0 }),
      insertText(text: string, span: TokenSpan) {
        if (rev !== span.draftRev) return false
        current = current.slice(0, span.start) + text + current.slice(span.end)
        rev++
        return true
      },
    }
    const undo = applyRewrite(actions, part, '修复这个问题。')!
    expect(current).toBe('\uFFFC  修复这个问题。\n\uFFFC')
    expect(actions.insertText(undo.text, undo.span)).toBe(true)
    expect(current).toBe('\uFFFC  fix this\n\uFFFC')
    expect(applyRewrite(actions, part, 'late')).toBeUndefined()
    expect(actions.insertText(undo.text, undo.span)).toBe(false)
  })

  it('does not replace whitespace, standalone references or chips between text runs', () => {
    expect(editableDraft({ draft: '  ', draftRev: 0, occurrences: [] })).toBeUndefined()
    expect(editableDraft({ draft: '@doc', draftRev: 0, occurrences: [{ offset: 0, length: 4 }] as never })).toBeUndefined()
    expect(editableDraft({ draft: 'a @doc b', draftRev: 0, occurrences: [{ offset: 2, length: 4 }] as never })).toBeUndefined()
  })
})
