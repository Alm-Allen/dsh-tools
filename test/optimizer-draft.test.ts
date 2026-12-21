import { describe, expect, it, vi } from 'vitest'
import { applyRewrite, editableDraft, planRewrite, readDraftQuotes } from '../src/client/prompt-optimizer/draft.ts'
import type { InputState, SessionInput, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import('@deepseek-ai/dsh-client-ui-primitives/src/client/markdown/quote-text.ts'))

function editor(current: string, rev = 3) {
  return {
    get text() { return current },
    captureInsertion: () => ({ draftRev: rev, start: 0, end: 0 }),
    insertText(text: string, span: TokenSpan) {
      if (rev !== span.draftRev) return false
      if (current.slice(span.start, span.end).includes('\uFFFC')) return false
      current = current.slice(0, span.start) + text + current.slice(span.end)
      rev++
      return true
    },
  }
}

describe('composer prompt optimization', () => {
  it('允许在句中引用一段 ReactiveX 说明后继续追问', () => {
    const prefix = '你提到的'
    const excerpt = 'ReactiveX 结合了观察者模式、迭代器模式、函数式编程和 LINQ 风格查询。'
    const suffix = '，其实我也不是很了解'
    const quote = { offset: prefix.length, length: excerpt.length + 2, text: excerpt }
    const draft = `${prefix}> ${excerpt} ${suffix}`
    const input = { draft, draftRev: 3, occurrences: [] } as InputState
    const session = { state: { getSnapshot: () => input }, draftSnapshot: { text: draft, quotes: [quote] } } as unknown as SessionInput
    const body = editableDraft(input, readDraftQuotes(session, input, 1))!
    expect(body.text).toEqual([prefix, suffix])
    const original = `${prefix}\uFFFC ${suffix}`
    const actions = editor(original)
    const edit = planRewrite(body, ['关于你提到的', '，其实我也不太了解。'])!
    const undo = applyRewrite(actions, edit)!
    expect(actions.text).toBe('关于你提到的\uFFFC ，其实我也不太了解。')
    expect(applyRewrite(actions, undo)).toBeDefined()
    expect(actions.text).toBe(original)
    expect(applyRewrite(actions, undo)).toBeUndefined()
  })

  it('只改有变化的正文，分段回包不完整或含引用占位符时拒绝整次回填', () => {
    const body = editableDraft({ draft: '前> 甲后', draftRev: 3, occurrences: [] }, [{ offset: 1, length: 3, text: '甲' }])!
    expect(planRewrite(body, body.text)?.changes).toEqual([])
    expect(planRewrite(body, ['前', '新'])?.changes).toEqual([{ start: 2, from: '后', to: '新' }])
    for (const invalid of ['合并正文', ['前'], ['前', '  '], ['前', '后', '多余'], ['前', '\uFFFC'], [null, '后']]) {
      expect(planRewrite(body, invalid)).toBeUndefined()
    }
  })

  it('首尾和相邻选文保留空段，中途拒绝写入时回滚已改正文', () => {
    const draft = '@file > 甲 前🌟> 乙> 丙 后 > 丁'
    const quotes = ['甲', '乙', '丙', '丁'].map(text => ({ offset: draft.indexOf(`> ${text}`), length: 3, text }))
    const body = editableDraft({ draft, draftRev: 3, occurrences: [{ offset: 0, length: 5 }] as never }, quotes)!
    expect(body.text).toEqual(['', '前🌟', '', '后', ''])
    expect(planRewrite(body, ['', '新版', '新增', '结尾', ''])).toBeUndefined()
    const edit = planRewrite(body, ['', '新版', '', '结尾', ''])!
    const original = '\uFFFC \uFFFC 前🌟\uFFFC\uFFFC 后 \uFFFC'
    const actions = editor(original)
    const insert = actions.insertText
    vi.spyOn(actions, 'insertText').mockImplementationOnce(insert).mockReturnValueOnce(false)
    expect(applyRewrite(actions, edit)).toBeUndefined()
    expect(actions.insertText).toHaveBeenCalledTimes(3)
    expect(actions.text).toBe(original)
  })

  it('replaces only the body and undoes it with a new guarded span', () => {
    const part = editableDraft({
      draft: '@file  fix this\n@chat', draftRev: 3,
      occurrences: [{ offset: 0, length: 5 }, { offset: 16, length: 5 }] as never,
    })!
    expect(part.text).toBe('fix this')
    const actions = editor('\uFFFC  fix this\n\uFFFC')
    const edit = planRewrite(part, '修复这个问题。')!
    const undo = applyRewrite(actions, edit)!
    expect(actions.text).toBe('\uFFFC  修复这个问题。\n\uFFFC')
    expect(applyRewrite(actions, undo)).toBeDefined()
    expect(actions.text).toBe('\uFFFC  fix this\n\uFFFC')
    expect(applyRewrite(actions, edit)).toBeUndefined()
    expect(applyRewrite(actions, undo)).toBeUndefined()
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
    expect(body.text).toBe('分析一下')
    const insertText = vi.fn(() => true)
    const edit = planRewrite(body, '请比较这两个方案。')!
    const undo = applyRewrite({ insertText, captureInsertion: () => ({ start: 0, end: 0, draftRev: 8 }) }, edit)!
    expect(insertText).toHaveBeenCalledWith('请比较这两个方案。', { start: 5, end: 9, draftRev: 7 })
    expect(undo).toEqual({ draftRev: 8, changes: [{ start: 5, from: '请比较这两个方案。', to: '分析一下' }] })
  })

  it('不把引用独占或与文件重叠的草稿误当作正文', () => {
    const quote = { offset: 0, length: 3, text: '甲' }
    const input = { draftRev: 1, occurrences: [] }
    expect(editableDraft({ ...input, draft: '> 甲 ' }, [quote])).toBeUndefined()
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
