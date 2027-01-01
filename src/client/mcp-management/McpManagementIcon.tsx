import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

type McpManagementIconProps = Pick<PropsRuntime<'settings.section.icon'>, 'size' | 'active'>

export function McpManagementIcon({ size, active }: McpManagementIconProps): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-mcp-management-icon data-active={active}>
      <circle cx="3.25" cy="8" r="1.75" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="12.75" cy="4" r="1.75" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="12.75" cy="12" r="1.75" stroke="currentColor" strokeWidth="1.3" />
      <path d="M4.8 7.3 11.4 4.7M4.8 8.7l6.6 2.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}
