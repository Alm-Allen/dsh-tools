import { createToolResultMessage, type Message } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, type Session } from '@deepseek-ai/dsh-session'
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

export function isMainCheckpoint(message: Message): boolean {
  return message.role === 'user' && String(message.source.kind) === 'compact-checkpoint'
}

// 只在首次遇到新摘要时检查它替换的消息 ID，不能按摘要出现的时间丢弃保留的尾部
export async function omitCoveredCheckpoints(
  transcript: AdvisorTranscriptProjection, sentIds: readonly string[], session: Partial<Pick<Session, 'readEvents'>>,
): Promise<void> {
  if (!session.readEvents || !sentIds.length || !transcript.messages.some(isMainCheckpoint)) return
  const sent = new Set(sentIds)
  const events = await session.readEvents()
  const covered = new Set<string>()
  for (const event of events) {
    if (event.type !== 'user/message' || !isMainCheckpoint(event.data) || event.surfaceOp === 'append') continue
    if (!event.sourceEventSeqs?.length) continue
    const known = event.sourceEventSeqs.every(seq => {
      const source = events[seq]
      if (!source) return false
      const message = deriveEventMessage(source)
      if (!message || message.role === 'system') return true
      if (message.role === 'assistant' && message.content.every(block => block.type === 'reasoning')) return true
      return sent.has(message.id) || covered.has(message.id)
    })
    if (known) covered.add(event.data.id)
  }
  transcript.messages = transcript.messages.filter(message => !covered.has(message.id))
}

// 转录只作为引用资料，不能把主代理的工具调用和回答当成顾问自己的操作
export function renderAdvisorTranscriptDocument(transcript: AdvisorTranscriptProjection, quotes: string[]): string {
  const parts: string[] = transcript.incremental
    ? ['<<<INCREMENTAL_UPDATE_OF_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>',
        'This is a follow-up consultation. Only main-agent conversation messages not supplied in an earlier consultation are quoted below; the transcript already supplied in your earlier consultation remains in your conversation history.']
    : ['<<<QUOTED_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>']
  if (!quotes.length) parts.push('No new main-agent conversation messages were supplied for this consultation.')
  for (const quote of quotes) parts.push(quote)
  parts.push('<<<END_QUOTED_MAIN_AGENT_CONVERSATION_TRANSCRIPT>>>')
  return parts.join('\n\n')
}
