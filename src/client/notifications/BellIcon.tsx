import { useEffect, useRef } from 'react'
import { ICON_REGULAR_STROKE } from '@deepseek-ai/dsh-client-ui-primitives'
import type { NotificationRecord } from './center.ts'

interface BellIconProps {
  readonly size?: number
  readonly ringOn?: readonly NotificationRecord[]
}

function swing(part: SVGElement, points: [offset: number, degrees: number][]): Animation {
  const frames = points.map(([offset, degrees]) => ({
    offset, transform: `rotate(${degrees}deg)`, easing: 'ease-in-out',
  }))
  return part.animate(frames, 1180)
}

export function BellIcon({ size = 18, ringOn }: BellIconProps): React.JSX.Element {
  const body = useRef<SVGGElement>(null)
  const clapper = useRef<SVGPathElement>(null)
  const previous = useRef(ringOn)

  useEffect(() => {
    // 初次挂载可能已有历史通知，之后只有实际投递才会产生新的非空快照
    if (previous.current === ringOn) return
    previous.current = ringOn
    if (!ringOn?.length || !body.current || !clapper.current || matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const rocking = swing(body.current, [
      [0, 0], [.055, -5], [.15, 19], [.28, -15], [.41, 10],
      [.53, -6], [.65, 3], [.75, -1.2], [.84, 0], [1, 0],
    ])
    // 铃锤随铃身移动，又绕内部悬点反摆，铃身停稳后仍有余摆
    const ringing = swing(clapper.current, [
      [0, 0], [.045, 6], [.12, -22], [.245, 21], [.37, -17],
      [.49, 14], [.61, -10], [.72, 7], [.83, -4], [.93, 2], [1, 0],
    ])
    return () => {
      rocking.cancel()
      ringing.cancel()
    }
  }, [ringOn])

  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" overflow="visible"
    stroke="currentColor" strokeWidth={ICON_REGULAR_STROKE} strokeLinecap="round" strokeLinejoin="round">
    <path vectorEffect="non-scaling-stroke" d="M8 1.25v1.1" />
    <g ref={body} style={{ transformOrigin: '8px 2.35px' }}>
      <path vectorEffect="non-scaling-stroke"
        d="M8 2.35a4 4 0 0 1 4 4c0 1.86.22 2.72 1.12 3.92.42.55.06 1.23-.63 1.23H3.51c-.69 0-1.05-.68-.63-1.23C3.78 9.07 4 8.21 4 6.35a4 4 0 0 1 4-4Z" />
      <path ref={clapper} style={{ transformOrigin: '8px 7.5px' }} vectorEffect="non-scaling-stroke"
        stroke="var(--dsw-alias-brand-primary-new-colorprimary-new-color)" d="M6.28 13.25a1.87 1.87 0 0 0 3.44 0" />
    </g>
  </svg>
}
