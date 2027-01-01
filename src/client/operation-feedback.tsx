import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives'

type Notify = (text: string, tone?: 'success' | 'error') => void
const Feedback = createContext<Notify>(() => {})

export function useOperationFeedback(): Notify {
  return useContext(Feedback)
}

// 同一入口只显示最近一次操作；放在弹窗外，关闭弹窗不会提前截断提示。
export function OperationFeedback({ children }: { children: ReactNode }): React.JSX.Element {
  const sequence = useRef(0)
  const [notice, setNotice] = useState<{ id: number; text: string; tone: 'success' | 'error' }>()
  const notify = useCallback<Notify>((text, tone = 'success') => {
    setNotice({ id: ++sequence.current, text, tone })
  }, [])
  return <Feedback.Provider value={notify}>
    {children}
    {notice && <Toast key={notice.id} text={notice.text}
      {...(notice.tone === 'success' ? { tone: 'success' as const } : { icon: <IconWarningOutlineRegular />, holdMs: 6000 })}
      onDone={() => setNotice(current => current === notice ? undefined : current)} />}
  </Feedback.Provider>
}
