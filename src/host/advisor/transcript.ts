import { createToolResultMessage, type Message } from '@deepseek-ai/dsh-llm'
import { visibleMainMessage } from '../quoted-message.ts'

export interface AdvisorTranscriptProjection {
  messages: Message[]
  includedMessageIds: string[]
  includedToolCallIds: string[]
  incremental: boolean
}

export function projectAdvisorTranscript(input: readonly Message[], options: {
  includeImages: boolean
  alreadyInjectedMessageIds?: readonly string[]
  alreadyInjectedToolCallIds?: readonly string[]
}): AdvisorTranscriptProjection {
  const injected = new Set(options.alreadyInjectedMessageIds)
  const knownCalls = new Set(options.alreadyInjectedToolCallIds)
  const resultIds = new Set(input.flatMap(message => message.role === 'tool' ? [message.toolCallId] : []))
  const messages: Message[] = []
  const includedMessageIds: string[] = []
  const includedToolCallIds: string[] = []
  for (const original of input) {
    if (injected.has(original.id)) continue
    const message = visibleMainMessage(original, options.includeImages)
    if (!message) continue
    // 跨轮到达的工具结果可以对应上一轮已经发过的调用
    if (message.role === 'tool' && !knownCalls.has(message.toolCallId)) continue
    messages.push(message)
    includedMessageIds.push(message.id)
    for (const block of message.content) {
      if (block.type !== 'tool-call') continue
      includedToolCallIds.push(block.id)
      knownCalls.add(block.id)
      if (!resultIds.has(block.id)) {
        messages.push(createToolResultMessage({
          callId: block.id,
          content: [{ type: 'text', text: '[No result is available for this tool call yet.]' }],
          isError: true,
        }))
      }
    }
  }
  return { messages, includedMessageIds, includedToolCallIds, incremental: options.alreadyInjectedMessageIds !== undefined }
}
