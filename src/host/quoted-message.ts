import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'

export function visibleMainMessage(message: Message, includeImages: boolean): Message | undefined {
  if (message.role === 'system') return undefined
  const content = message.content.filter(block => block.type !== 'reasoning').map((block): ContentBlock => {
    if (block.type === 'image' && !includeImages) return { type: 'text', text: '[image: text-only model]' }
    return block
  })
  if (content.length === 0 && message.role !== 'tool') return undefined
  return { ...message, content }
}

export function textOfBlock(block: ContentBlock): string {
  if (block.type === 'text') return block.text
  if (block.type === 'tool-call') return `[tool call ${block.name}] ${block.arguments}`
  if (block.type === 'image') return '[image]'
  if (block.type === 'file') return '[file]'
  return ''
}

// 只引用主会话的可见内容，不让被调用的模型把工具记录当作自己执行的操作
export function quoteMainMessage(message: Message, index?: number): string {
  let speaker: string
  if (message.role === 'assistant') speaker = 'MAIN AGENT MESSAGE (written by the main agent, not by you)'
  else if (message.role === 'tool') speaker = 'TOOL RESULT returned to the main agent'
  else if (message.role === 'user') {
    const kind = message.source.kind
    speaker = kind === 'user' ? 'HUMAN USER MESSAGE' : `INJECTED USER-ROLE CONTEXT (${kind}, not a human message)`
  } else speaker = 'DEVELOPER CONTEXT FOR THE MAIN AGENT'
  const prefix = index === undefined ? '' : `[${index + 1}] `
  return `${prefix}${speaker}\n\n${message.content.map(textOfBlock).join('\n')}`
}
