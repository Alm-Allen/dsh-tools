import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

type UsageStatsIconProps = Pick<PropsRuntime<'settings.section.icon'>, 'size' | 'active'>

export function UsageStatsIcon({ size, active }: UsageStatsIconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-usage-stats-icon data-active={active}>
      <path d="M1.75 8.25h2.25l1.45-3.6L8 12.25l1.7-4.15h4.55" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
