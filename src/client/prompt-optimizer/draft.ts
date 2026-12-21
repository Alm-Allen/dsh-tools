import type { DraftQuote, InputActions, InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { formatQuoteText } from '@deepseek-ai/dsh-client-ui-primitives'
import { isOptimizerRewrite, type OptimizerBody } from '../../shared/prompt-optimizer.ts'

interface EditableDraft {
  draftRev: number
  text: OptimizerBody
  parts: { start: number; text: string; index: number }[]
}

interface Change {
  start: number
  from: string
  to: string
}

export interface DraftEdit {
  draftRev: number
  changes: Change[]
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

// draft 中引用是展开的文本，编辑器坐标中每个引用只占一位。保留引用两侧的原始空白
export function editableDraft(
  { draft, draftRev, occurrences }: Pick<InputState, 'draft' | 'draftRev' | 'occurrences'>,
  quotes: readonly DraftQuote[] = [],
): EditableDraft | undefined {
  const chips = quotes.length ? [...occurrences, ...quotes].sort((a, b) => a.offset - b.offset) : occurrences
  const parts: EditableDraft['parts'] = []
  let quoteIndex = 0
  let trailingReference = false
  let offset = 0
  let collapsed = 0
  for (let i = 0; i <= chips.length; i++) {
    const chip = chips[i]
    if (chip && chip.offset < offset) return undefined
    const raw = draft.slice(offset, chip?.offset ?? draft.length)
    const text = raw.trim()
    if (text) {
      if (trailingReference) return undefined
      parts.push({ start: offset - collapsed + raw.indexOf(text), text, index: quoteIndex })
    }
    if (chip) {
      if ('text' in chip) quoteIndex++
      else if (parts.length) trailingReference = true
      offset = chip.offset + chip.length
      collapsed += chip.length - 1
    }
  }
  if (!parts.length) return undefined
  if (parts.length === 1) return { draftRev, parts, text: parts[0]!.text }
  const text = Array<string>(quotes.length + 1).fill('')
  for (const part of parts) text[part.index] = part.text
  return { draftRev, parts, text }
}

export function planRewrite(original: EditableDraft, result: unknown): DraftEdit | undefined {
  if (!isOptimizerRewrite(original.text, result)) return undefined
  const changes: Change[] = []
  for (const { start, text, index } of original.parts) {
    const to = typeof result === 'string' ? result : result[index]!.trim()
    if (to !== text) changes.push({ start, from: text, to })
  }
  // 先改右侧，左侧的原始坐标才不会漂移；撤销时按相反顺序恢复
  return { draftRev: original.draftRev, changes: changes.reverse() }
}

export function applyRewrite(actions: Pick<InputActions, 'insertText' | 'captureInsertion'>, edit: DraftEdit): DraftEdit | undefined {
  let draftRev = edit.draftRev
  const insert = ({ start, from, to }: Change) => {
    if (!actions.insertText(to, { draftRev, start, end: start + from.length })) return false
    draftRev = actions.captureInsertion().draftRev
    return true
  }
  const undo: Change[] = []
  try {
    for (const change of edit.changes) {
      if (!insert(change)) return undefined
      undo.push({ start: change.start, from: change.to, to: change.from })
    }
    return { draftRev, changes: undo.reverse() }
  } finally {
    // DSH 每次只接受一个范围。中途失败时仍按修订号回滚，不覆盖新输入
    if (undo.length !== edit.changes.length) {
      for (const change of undo.reverse()) if (!insert(change)) break
    }
  }
}
