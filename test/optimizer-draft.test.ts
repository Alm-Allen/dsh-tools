import { describe, expect, it, vi } from 'vitest'
import { applyRewrite, editableDraft, readDraftQuotes } from '../src/client/prompt-optimizer/draft.ts'
import type { InputState, SessionInput, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import('@deepseek-ai/dsh-client-ui-primitives/src/client/markdown/quote-text.ts'))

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

  it('合并选文与文件、会话引用的坐标，只改写并撤销中间正文', () => {
    const draft = '> 方案🌟\n> 下一行 @file  分析一下\n> 对照 @chat'
    const input = { draft, draftRev: 7, occurrences: [
      { offset: draft.indexOf('@file'), length: 5 }, { offset: draft.indexOf('@chat'), length: 5 },
    ] } as InputState
    const quotes = [
      { offset: 0, length: draft.indexOf(' @file'), text: '方案🌟\n下一行', summary: { label: '仅供展示' } },
      { offset: draft.indexOf('> 对照'), length: 4, text: '对照' },
    ]
    const session = { state: { getSnapshot: () => input }, draftSnapshot: { text: draft, quotes } } as unknown as SessionInput
    const selected = readDraftQuotes(session, input, 2)
    expect(selected?.map(quote => quote.text)).toEqual(['方案🌟\n下一行', '对照'])
    const body = editableDraft(input, selected)!
    expect(body).toEqual({ text: '分析一下', span: { start: 5, end: 9, draftRev: 7 } })
    const insertText = vi.fn(() => true)
    const undo = applyRewrite({ insertText, captureInsertion: () => ({ start: 0, end: 0, draftRev: 8 }) }, body, '请比较这两个方案。')!
    expect(insertText).toHaveBeenCalledWith('请比较这两个方案。', body.span)
    expect(undo).toEqual({ text: '分析一下', span: { start: 5, end: 14, draftRev: 8 } })
  })

  it('不把引用独占、分隔正文或与文件重叠的草稿误当作正文', () => {
    const quote = { offset: 0, length: 3, text: '甲' }
    const input = { draftRev: 1, occurrences: [] }
    expect(editableDraft({ ...input, draft: '> 甲 ' }, [quote])).toBeUndefined()
    expect(editableDraft({ ...input, draft: '前> 甲 后' }, [{ ...quote, offset: 1 }])).toBeUndefined()
    expect(editableDraft({ ...input, draft: '> 甲 后', occurrences: [{ offset: 1, length: 2 }] as never }, [quote])).toBeUndefined()
    expect(editableDraft({ ...input, draft: '正文 > 甲' }, [{ ...quote, offset: 3 }])?.text).toBe('正文')
    expect(editableDraft({ ...input, draft: '> 甲 正文' })?.text).toBe('> 甲 正文')
  })

  it('拒绝缺失、过期、错位或不完整的选文快照', () => {
    const input = { draft: '> 原文 正文', draftRev: 3 } as InputState
    const quote = { offset: 0, length: 4, text: '原文' }
    const read = (quotes: unknown, text = input.draft, draftRev = 3, count = 1) => readDraftQuotes({
      state: { getSnapshot: () => ({ draftRev }) }, draftSnapshot: { text, quotes },
    } as unknown as SessionInput, input, count)
    expect(readDraftQuotes(undefined, input, 1)).toBeUndefined()
    expect(read(undefined)).toBeUndefined()
    expect(read([quote], '另一份草稿')).toBeUndefined()
    expect(read([quote], input.draft, 4)).toBeUndefined()
    expect(read([quote], input.draft, 3, 2)).toBeUndefined()
    expect(read([quote, quote], input.draft, 3, 2)).toBeUndefined()
    for (const change of [{ offset: -1 }, { offset: 1 }, { length: 3 }, { text: '摘要' }, { text: null }]) {
      expect(read([{ ...quote, ...change }])).toBeUndefined()
    }
  })

  it('does not replace whitespace, standalone references or chips between text runs', () => {
    expect(editableDraft({ draft: '  ', draftRev: 0, occurrences: [] })).toBeUndefined()
    expect(editableDraft({ draft: '@doc', draftRev: 0, occurrences: [{ offset: 0, length: 4 }] as never })).toBeUndefined()
    expect(editableDraft({ draft: 'a @doc b', draftRev: 0, occurrences: [{ offset: 2, length: 4 }] as never })).toBeUndefined()
  })
})
