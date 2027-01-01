import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

type UsageStatsIconProps = Pick<PropsRuntime<'settings.section.icon'>, 'size' | 'active'>

export function UsageStatsIcon({ size, active }: UsageStatsIconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-usage-stats-icon data-active={active}>
      <path d="M2.5 13.25h11" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" opacity="0.35" />
      <rect x="3" y="8.5" width="2.6" height="4.1" rx="0.8" fill="currentColor" opacity={active ? 0.65 : 0.45} />
      <rect x="6.7" y="5.4" width="2.6" height="7.2" rx="0.8" fill="currentColor" opacity={active ? 0.85 : 0.55} />
      <rect x="10.4" y="3" width="2.6" height="9.6" rx="0.8" fill="currentColor" opacity={active ? 1 : 0.65} />
    </svg>
  )
}
