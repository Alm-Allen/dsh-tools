import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { DraftQuote, InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, IconSparkleRegular, Toast, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { OPTIMIZER_PATH, type OptimizerRequest, type OptimizerResponse } from '../../shared/prompt-optimizer.ts'
import type { NS_SEED, SeedLocaleKey } from '../seed/locales.ts'
import { applyRewrite, editableDraft, readDraftQuotes, type DraftEdit } from './draft.ts'
import { OptimizerRipple } from './OptimizerRipple.tsx'

type Props = Pick<PropsRuntime<'conversation.input.right'>, 'sessionId' | 'useInput' | 'inputActions'> & PropsLocale<typeof NS_SEED> & {
  getSessionInput: () => SessionInput | undefined
}

interface Notice {
  id: number
  message: SeedLocaleKey
  undo?: DraftEdit
}

const HOP_PATHS = [
  ['main', 'M5.875 3C5.875 6.33333 7.54167 8 10.875 8C7.54167 8 5.875 9.66667 5.875 13C5.875 9.66667 4.20833 8 0.875 8C4.20833 8 5.875 6.33333 5.875 3Z'],
  ['top', 'M12.375 1.55823C12.375 3.39156 13.2917 4.30823 15.125 4.30823C13.2917 4.30823 12.375 5.22489 12.375 7.05823C12.375 5.22489 11.4583 4.30823 9.625 4.30823C11.4583 4.30823 12.375 3.39156 12.375 1.55823Z'],
  ['bottom', 'M12.375 10.4418C12.375 11.7751 13.0417 12.4418 14.375 12.4418C13.0417 12.4418 12.375 13.1084 12.375 14.4418C12.375 13.1084 11.7083 12.4418 10.375 12.4418C11.7083 12.4418 12.375 11.7751 12.375 10.4418Z'],
] as const

// 拆自 IconSparkleRegular 的 sparkle 字形，三颗星要分别错峰才能摆出逐颗弹跳
const HOP_CSS = `
.dsh-tools-optimizer-hop__star {
  transform-box: fill-box;
  transform-origin: center;
  animation: dsh-tools-optimizer-hop 1.6s cubic-bezier(.34, 0, .24, 1) infinite both;
}
.dsh-tools-optimizer-hop__main { --hop-lift: -2.5px; --hop-turn: 10deg; --hop-scale: 1.17; animation-delay: 0ms; }
.dsh-tools-optimizer-hop__top { --hop-lift: -2.1px; --hop-turn: 14deg; --hop-scale: 1.22; animation-delay: 140ms; }
.dsh-tools-optimizer-hop__bottom { --hop-lift: -1.9px; --hop-turn: 12deg; --hop-scale: 1.22; animation-delay: 280ms; }
@keyframes dsh-tools-optimizer-hop {
  0%, 60%, 100% { transform: translateY(0) scale(1) rotate(0deg); }
  8% { transform: translateY(.55px) scale(.88) rotate(0deg); }
  22% { transform: translateY(var(--hop-lift)) scale(var(--hop-scale)) rotate(var(--hop-turn)); }
  36% { transform: translateY(0) scale(.94) rotate(0deg); }
  46% { transform: translateY(-.45px) scale(1.04) rotate(0deg); }
  55% { transform: translateY(0) scale(1) rotate(0deg); }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-tools-optimizer-hop__star { animation: none; }
}
`

export function OptimizerSparkle({ active, hopping = false }: { active: boolean; hopping?: boolean }): React.JSX.Element {
  const id = useId()
  const size = 20
  const icon = <IconSparkleRegular size={size} />
  if (hopping) return <span style={{ display: 'inline-flex' }}>
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={{ overflow: 'visible' }}>
      <defs>
        <linearGradient id={`${id}-hop-color`} gradientUnits="userSpaceOnUse" x1="0" y1="13.6" x2="16" y2="2.4">
          <stop stopColor="#3185f6" />
          <stop offset="55%" stopColor="#795cf2" />
          <stop offset="100%" stopColor="#e35294" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#${id}-hop-color)`} strokeWidth={1}>
        {HOP_PATHS.map(([star, d]) => <path key={star} className={`dsh-tools-optimizer-hop__star dsh-tools-optimizer-hop__${star}`} data-optimizer-hop={star} d={d} vectorEffect="non-scaling-stroke" />)}
      </g>
    </svg>
    <style>{HOP_CSS}</style>
  </span>
  return <span style={{ display: 'inline-flex' }}>
    {!active ? icon : <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-color`} x1="0%" y1="85%" x2="100%" y2="15%">
          <stop stopColor="#3185f6" />
          <stop offset="55%" stopColor="#795cf2" />
          <stop offset="100%" stopColor="#e35294" />
        </linearGradient>
        <mask id={`${id}-stars`} maskUnits="userSpaceOnUse" x={0} y={0} width={size} height={size} style={{ maskType: 'alpha' }}>
          {icon}
        </mask>
      </defs>
      <rect width={size} height={size} fill={`url(#${id}-color)`} mask={`url(#${id}-stars)`} />
    </svg>}
  </span>
}

export function PromptOptimizer({ sessionId, useInput, inputActions, getSessionInput, t }: Props): React.JSX.Element {
  const input: InputState = useInput((state: InputState) => state)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<Notice>()
  const request = useRef<AbortController>()
  const sequence = useRef(0)
  const disabled = pending || input.phase !== 'plain' || !input.draft.trim()
  const title = t(pending ? 'optimizerBusy' : 'optimizerTitle')

  useLayoutEffect(() => {
    setPending(false)
    setNotice(undefined)
    return () => {
      request.current?.abort()
      request.current = undefined
    }
  }, [sessionId, inputActions])

  const notify = (message: SeedLocaleKey, undo?: DraftEdit) => setNotice({ id: ++sequence.current, message, undo })
  const optimize = async (button: HTMLButtonElement) => {
    if (disabled || request.current) return
    const card = button.closest<HTMLElement>('[data-composer-card]')
    if (!card) return notify('optimizerChanged')
    const quoteCount = card.querySelectorAll('[data-composer-quote]').length
    let quotes: readonly DraftQuote[] | undefined
    if (quoteCount) {
      try {
        quotes = readDraftQuotes(getSessionInput(), input, quoteCount)
      } catch {
        return notify('optimizerQuoteUnavailable')
      }
      if (!quotes) return notify('optimizerQuoteUnavailable')
    }
    const original = editableDraft(input, quotes)
    if (!original) return notify('optimizerReferences')
    if (inputActions.captureInsertion().draftRev !== original.span.draftRev) return notify('optimizerChanged')

    const controller = new AbortController()
    request.current = controller
    setNotice(undefined)
    setPending(true)
    const editor = card.querySelector<HTMLElement>('[data-composer-input]')
    const restoreFocus = document.activeElement === editor || document.activeElement === button
    const lock = new AbortController()
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.target !== card) return
      event.preventDefault()
      event.stopPropagation()
      controller.abort()
    }
    // Lexical 的 contenteditable 由宿主管理。仅在请求期间隔离当前编辑区，保留原生停止按钮
    try {
      if (editor && !editor.inert) {
        if (restoreFocus) card.focus({ preventScroll: true })
        editor.inert = true
        lock.signal.addEventListener('abort', () => { editor.inert = false }, { once: true })
        controller.signal.addEventListener('abort', () => lock.abort(), { once: true })
        card.addEventListener('keydown', cancel, { signal: lock.signal })
      }
      const response = await fetch(OPTIMIZER_PATH, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, draft: original.text, quotes: quotes?.map(quote => quote.text) } satisfies OptimizerRequest),
      })
      const result = await response.json() as OptimizerResponse
      if (controller.signal.aborted || !button.isConnected || !card.checkVisibility()) return
      if (!result.ok) {
        if (result.error === 'unconfigured') return notify('optimizerSetup')
        if (result.error === 'unavailable') return notify('optimizerUnavailable')
        if (result.error === 'effortUnavailable') return notify('optimizerEffortUnavailable')
        if (result.error === 'timeout') return notify('optimizerTimeout')
        return notify('optimizerFailed')
      }
      if (!response.ok || typeof result.text !== 'string' || !result.text.trim() || /[\uE100-\uE11D\uFFFC]/u.test(result.text)) return notify('optimizerFailed')
      if (inputActions.captureInsertion().draftRev !== original.span.draftRev) return notify('optimizerChanged')
      if (original.text === result.text) return notify('optimizerUnchanged')
      lock.abort()
      const undo = applyRewrite(inputActions, original, result.text)
      if (!undo) return notify('optimizerChanged')
      notify('optimizerDone', undo)
    } catch {
      if (!controller.signal.aborted) notify('optimizerFailed')
    } finally {
      lock.abort()
      if (request.current === controller) {
        request.current = undefined
        setPending(false)
        if (restoreFocus && document.activeElement === card && editor?.isContentEditable) editor.focus({ preventScroll: true })
      }
    }
  }

  const undo = notice?.undo
  const restore = () => {
    if (undo && inputActions.insertText(undo.text, undo.span)) setNotice(undefined)
    else notify('optimizerChanged')
  }
  return <>
    <Tooltip label={title} side="top" portal delayMs={350}>
      {/* 与模型选择器共用弹性布局，排在它之后，不占用语音输入的独占插槽 */}
      <span style={{ display: 'inline-flex', flex: 'none', order: 1 }}>
        <Button size="sm" variant="ghost" style={{ width: 28, padding: 0 }} aria-label={title} aria-busy={pending}
          disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={event => { void optimize(event.currentTarget) }}>
          {pending ? <OptimizerSparkle active hopping /> : <OptimizerSparkle active={!disabled} />}
          <OptimizerRipple active={pending} />
        </Button>
      </span>
    </Tooltip>
    {notice && <Toast key={notice.id} text={t(notice.message)} onDone={() => setNotice(undefined)} holdMs={undo ? 7000 : 4500}
      {...(undo && { tone: 'success', actions: [{ label: t('optimizerUndo'), prefix: ' ', onClick: restore }] })} />}
  </>
}
