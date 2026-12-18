import type { InputActions, InputState, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'

export interface DraftEdit {
  text: string
  span: TokenSpan
}

// draft 中引用是展开的文本，编辑器坐标中每个引用只占一位。只替换一段连续正文，避免拆掉引用
export function editableDraft({ draft, draftRev, occurrences }: Pick<InputState, 'draft' | 'draftRev' | 'occurrences'>): DraftEdit | undefined {
  let part: DraftEdit | undefined
  let offset = 0
  let collapsed = 0
  for (let i = 0; i <= occurrences.length; i++) {
    const chip = occurrences[i]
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
