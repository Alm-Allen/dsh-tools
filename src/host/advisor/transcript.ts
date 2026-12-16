import { createToolResultMessage, type ContentBlock, type Message } from '@deepseek-ai/dsh-llm'
import { estimateAdvisorTokens } from './prompt.ts'

export interface AdvisorTranscriptProjection {
  messages: Message[]
  omittedMessages: number
  orphanedToolCalls: number
  /** Stable ids of original parent messages whose visible content this projection carries. */
  includedMessageIds?: readonly string[]
  /** Tool-call ids visible in those messages, including calls from earlier increments. */
  includedToolCallIds?: readonly string[]
  /** True when this is an append-only update to an existing advisor conversation. */
  incremental?: true
}

const TRIM_HEAD_CHARS = 4_000
const TRIM_TAIL_CHARS = 2_000

function blockText(block: ContentBlock): string {
  if (block.type === 'text') return block.text
  if (block.type === 'tool-call') return `[tool call ${block.name}] ${block.arguments}`
  if (block.type === 'image') return '[image]'
  if (block.type === 'file') return '[file]'
  return ''
}

function textOf(message: Message): string {
  return message.content.map(blockText).join('\n')
}

function estimate(message: Message): number {
  return Math.max(8, Math.ceil(estimateAdvisorTokens(textOf(message)) * 1.25) + 64
    + message.content.reduce((sum, block) => sum + (block.type === 'image' ? 1024 : 0), 0))
}

/** Conservative input estimate for the projected messages the advisor will receive. */
export function estimateAdvisorTranscript(messages: readonly Message[]): number {
  return messages.reduce((sum, message) => sum + estimate(message), 0)
}

function projectionWithIds(
  input: readonly Message[],
  messages: Message[],
  omittedMessages: number,
  orphanedToolCalls: number,
  incremental = false,
): AdvisorTranscriptProjection {
  const sourceIds = new Set(input.map((message) => String(message.id)))
  const included = messages.filter((message) => sourceIds.has(String(message.id)))
  return {
    messages,
    omittedMessages,
    orphanedToolCalls,
    includedMessageIds: included.map((message) => String(message.id)),
    includedToolCallIds: included.flatMap((message) => message.content
      .filter((block) => block.type === 'tool-call')
      .map((block) => String(block.id))),
    ...(incremental ? { incremental: true as const } : {}),
  }
}

function withoutImages(messages: readonly Message[]): Message[] {
  return messages.map((message) => ({
    ...message,
    content: message.content.map((block): ContentBlock => block.type === 'image'
      ? { type: 'text', text: '[An image appears here; the selected advisor accepts text only.]' }
      : block),
  })) as Message[]
}

/** Parent reasoning is private: drop only those blocks, keeping the rest of the message. */
function withoutReasoning(messages: readonly Message[]): Message[] {
  return messages.map((message) => message.content.some((block) => block.type === 'reasoning')
    ? { ...message, content: message.content.filter((block) => block.type !== 'reasoning') } as Message
    : message)
}

/**
 * Collapse a message larger than the whole budget into a head/tail excerpt; otherwise
 * one oversized result evicts all recent evidence or arrives as unexplained truncation.
 */
function trimToBudget(message: Message, characters: number): Message {
  const structural = message.content.filter((block) => block.type !== 'text')
  const prose = message.content
    .filter((block) => block.type === 'text')
    .map(blockText).join('\n')
  if (prose.length <= characters) return message
  const head = prose.slice(0, Math.min(TRIM_HEAD_CHARS, Math.floor(characters * 0.6)))
  const tail = prose.slice(prose.length - Math.min(TRIM_TAIL_CHARS, Math.floor(characters * 0.3)))
  const dropped = prose.length - head.length - tail.length
  const excerpt = `${head}\n…[${dropped} characters of this ${message.role} message were omitted to fit the advisor context window]…\n${tail}`
  const content: ContentBlock[] = [{ type: 'text', text: excerpt }, ...structural]
  return { ...message, content } as Message
}

/**
 * Fit the original task and recent evidence into the Advisor budget. Calls and
 * results travel as pairs: a `tool-call` is never sent without its result.
 */
export function projectAdvisorTranscript(
  input: readonly Message[],
  options: { contextTokenBudget: number; maxTokens: number; includeImages: boolean; reservedTokens?: number },
): AdvisorTranscriptProjection {
  // Never forward the parent's system prompt: in PTC it embeds the whole
  // run_code SDK and makes the advisor inherit an irrelevant, huge instruction block.
  const candidates = withoutReasoning(input.filter((message) => message.role !== 'system'))
  const projected = options.includeImages ? [...candidates] : withoutImages(candidates)
  const firstTaskIndex = projected.findIndex((message) => message.role === 'user' && textOf(message).trim() !== '')
  if (firstTaskIndex < 0) return projectionWithIds(input, projected, 0, 0)
  // `reservedTokens` is the caller's system prompt outside the transcript; deduct it
  // here or a long evidence attachment silently pushes the request past the window.
  const reserved = Math.max(0, options.reservedTokens ?? 0)
  const budget = Math.max(1_000, options.contextTokenBudget - options.maxTokens - reserved)
  const first = projected[firstTaskIndex]!
  const latest = projected[projected.length - 1]!
  const selected = new Set<Message>([first, latest])
  let spent = estimate(first) + (latest === first ? 0 : estimate(latest))
  for (let index = projected.length - 2; index > firstTaskIndex; index--) {
    const message = projected[index]!
    const cost = estimate(message)
    if (spent + cost > budget) continue
    selected.add(message)
    spent += cost
  }
  const kept = projected.filter((message) => selected.has(message))
  const repaired = repairToolPairs(kept)
  // Selection already fits the whole set; only a single message larger than the entire
  // budget is excerpted here.
  const budgetCharacters = Math.max(600, Math.floor(budget * 4))
  let messages = repaired.messages.map((message) => trimToBudget(message, budgetCharacters))
  // The original task and newest message are kept whatever they cost, so only that pair
  // can push the set past the budget; only then does it fall back to an equal share.
  if (estimate(first) + (latest === first ? 0 : estimate(latest)) > budget) {
    const share = Math.max(600, Math.floor(budgetCharacters / Math.max(1, messages.length)))
    messages = messages.map((message) => trimToBudget(message, share))
  }
  // Trimming is the only pass that rewrites a body, so re-check the pairing invariant.
  const trimmed = repairToolPairs(messages)
  return projectionWithIds(input, trimmed.messages, projected.length - kept.length, repaired.orphaned + trimmed.orphaned)
}

/**
 * Project only parent messages not covered by an earlier advisor consultation.
 * Previously supplied tool calls stay visible as known ids so a newly appended
 * result does not become an orphan merely because its call crossed the boundary.
 */
export function projectAdvisorTranscriptIncrement(
  input: readonly Message[],
  options: {
    contextTokenBudget: number
    maxTokens: number
    includeImages: boolean
    reservedTokens?: number
    alreadyInjectedMessageIds: readonly string[]
    alreadyInjectedToolCallIds?: readonly string[]
  },
): AdvisorTranscriptProjection {
  const already = new Set(options.alreadyInjectedMessageIds.map(String))
  const knownCalls = new Set((options.alreadyInjectedToolCallIds ?? []).map(String))
  const candidates = withoutReasoning(input.filter((message) => message.role !== 'system'))
  const projected = options.includeImages ? [...candidates] : withoutImages(candidates)
  const pending = projected.filter((message) => !already.has(String(message.id)))
  if (pending.length === 0) return projectionWithIds(input, [], 0, 0, true)

  const reserved = Math.max(0, options.reservedTokens ?? 0)
  const budget = Math.max(1_000, options.contextTokenBudget - options.maxTokens - reserved)
  const callOwners = new Map<string, number>()
  pending.forEach((message, index) => {
    for (const block of message.content) {
      if (block.type === 'tool-call' && !callOwners.has(String(block.id))) callOwners.set(String(block.id), index)
    }
  })
  const selected = new Set<number>()
  let spent = 0
  for (let index = pending.length - 1; index >= 0; index--) {
    if (selected.has(index)) continue
    const message = pending[index]!
    const group = [index]
    if (message.role === 'tool' && !knownCalls.has(String(message.toolCallId))) {
      const owner = callOwners.get(String(message.toolCallId))
      if (owner === undefined) continue
      if (!selected.has(owner)) group.push(owner)
    }
    const cost = group.reduce((sum, item) => sum + estimate(pending[item]!), 0)
    if (selected.size > 0 && spent + cost > budget) continue
    for (const item of group) selected.add(item)
    spent += cost
  }
  // A malformed-only batch can leave nothing selectable; returning an empty
  // increment is still safer than forwarding an orphaned result out of context.
  let messages = pending.filter((_message, index) => selected.has(index))
  const repaired = repairToolPairs(messages, knownCalls)
  const budgetCharacters = Math.max(600, Math.floor(budget * 4))
  messages = repaired.messages.map((message) => trimToBudget(message, budgetCharacters))
  if (spent > budget) {
    const share = Math.max(600, Math.floor(budgetCharacters / Math.max(1, messages.length)))
    messages = messages.map((message) => trimToBudget(message, share))
  }
  const trimmed = repairToolPairs(messages, knownCalls)
  return projectionWithIds(
    input,
    trimmed.messages,
    pending.length - selected.size,
    repaired.orphaned + trimmed.orphaned,
    true,
  )
}

/**
 * Drop orphaned tool results and answer every orphaned call with an explicit
 * placeholder in one forward pass, keeping cost linear.
 */
function repairToolPairs(messages: readonly Message[], knownCallIds: ReadonlySet<string> = new Set()): { messages: Message[]; orphaned: number } {
  const callIds = new Set<string>()
  const resultIds = new Set<string>()
  for (const message of messages) {
    for (const block of message.content) if (block.type === 'tool-call') callIds.add(block.id)
    if (message.role === 'tool') resultIds.add(String(message.toolCallId))
  }
  const out: Message[] = []
  let orphaned = 0
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (message.role === 'tool') {
      if (callIds.has(String(message.toolCallId)) || knownCallIds.has(String(message.toolCallId))) out.push(message)
      continue
    }
    out.push(message)
    const calls = message.content.filter((block) => block.type === 'tool-call')
    if (calls.length === 0) continue
    // Placeholders go directly after the call; surviving real results follow on the
    // main loop's next iterations.
    for (const block of calls) {
      if (block.type !== 'tool-call' || resultIds.has(block.id) || knownCallIds.has(String(block.id))) continue
      orphaned += 1
      out.push(createToolResultMessage({
        callId: block.id as never,
        content: [{ type: 'text', text: '[This tool result fell outside the advisor context window and is unavailable.]' }],
        isError: true,
      }))
    }
  }
  return { messages: out, orphaned }
}
