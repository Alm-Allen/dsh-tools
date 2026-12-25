import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react'

export const WORK_HISTORY_EDITOR_MAX_HEIGHT = 360

const useClientLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const workHistoryEditorStyle: CSSProperties = {
  background: 'var(--dsw-alias-bg-base)', border: '0.5px solid var(--dsw-alias-border-l4)', borderRadius: 'var(--dsw-radius-sm)',
  boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', flex: '1 1 auto', font: 'inherit', fontSize: 14,
  lineHeight: '22px', margin: 0, maxHeight: WORK_HISTORY_EDITOR_MAX_HEIGHT, minHeight: 96, minWidth: 0, outline: 'none',
  overflowY: 'auto', padding: '8px 10px', resize: 'none', whiteSpace: 'pre-wrap', width: '100%',
}

export function WorkHistoryEditor({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useClientLayoutEffect(() => {
    const node = ref.current
    if (node === null) return
    const fit = (): void => {
      node.style.height = 'auto'
      node.style.height = `${Math.min(node.scrollHeight, WORK_HISTORY_EDITOR_MAX_HEIGHT)}px`
      node.style.overflowY = node.scrollHeight > WORK_HISTORY_EDITOR_MAX_HEIGHT ? 'auto' : 'hidden'
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [value])
  return <textarea ref={ref} data-work-history-proposal-editor="" aria-label={label} value={value} rows={4} style={workHistoryEditorStyle}
    onChange={event => onChange(event.currentTarget.value)} onKeyDown={event => event.stopPropagation()} />
}
