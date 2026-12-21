import type { DraftQuote, InputActions, InputState, SessionInput, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives'

export interface DraftEdit {
  text: string
  span: TokenSpan
}

// SessionInput 声明未公开实时快照。只接受当前修订且能逐一匹配原生节点的选文，不从显示摘要猜原文或位置
export function readDraftQuotes(session: SessionInput | undefined, input: InputState, count: number): readonly DraftQuote[] | undefined {
  if (!session || session.state.getSnapshot().draftRev !== input.draftRev || !('draftSnapshot' in session)) return
  const snapshot = session.draftSnapshot
  if (!snapshot || typeof snapshot !== 'object' || !('text' in snapshot) || snapshot.text !== input.draft) return
  if (!('quotes' in snapshot) || !Array.isArray(snapshot.quotes) || snapshot.quotes.length !== count) return
  let end = 0
  for (const quote of snapshot.quotes) {
    if (!quote || typeof quote.text !== 'string' || !quote.text.trim()) return
    if (!Number.isSafeInteger(quote.offset) || quote.offset < end) return
    const formatted = formatQuoteText(quote.text)
    if (quote.length !== formatted.length || !input.draft.startsWith(formatted, quote.offset)) return
    end = quote.offset + quote.length
  }
  return snapshot.quotes
}

// draft 中引用是展开的文本，编辑器坐标中每个引用只占一位。只替换一段连续正文，避免拆掉引用
export function editableDraft(
  { draft, draftRev, occurrences }: Pick<InputState, 'draft' | 'draftRev' | 'occurrences'>,
  quotes: readonly DraftQuote[] = [],
): DraftEdit | undefined {
  const chips = quotes.length ? [...occurrences, ...quotes].sort((a, b) => a.offset - b.offset) : occurrences
  let part: DraftEdit | undefined
  let offset = 0
  let collapsed = 0
  for (let i = 0; i <= chips.length; i++) {
    const chip = chips[i]
    if (chip && chip.offset < offset) return undefined
    const raw = draft.slice(offset, chip?.offset ?? draft.length)
    const text = raw.trim()
    if (text) {
      if (part) return undefined
      const start = offset - collapsed + raw.indexOf(text)
      part = { text, span: { start, end: start + text.length, draftRev } }
    }
    if (chip) {
      offset = chip.offset + chip.length
      collapsed += chip.length - 1
    }
  }
  return part
}

export function applyRewrite(actions: Pick<InputActions, 'insertText' | 'captureInsertion'>, original: DraftEdit, text: string): DraftEdit | undefined {
  if (!actions.insertText(text, original.span)) return undefined
  const { start } = original.span
  return { text: original.text, span: { draftRev: actions.captureInsertion().draftRev, start, end: start + text.length } }
}
