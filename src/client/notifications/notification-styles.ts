import type { CSSProperties } from 'react'

export const notificationBodyTextStyle: CSSProperties = { fontSize: 14, lineHeight: '22px' }

export const notificationTitleTextStyle: CSSProperties = { ...notificationBodyTextStyle, fontWeight: 600 }

export const notificationMessageTextStyle: CSSProperties = {
  ...notificationBodyTextStyle,
  color: 'var(--dsw-alias-label-secondary)',
  overflowWrap: 'anywhere',
}

export const notificationMetaTextStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary)',
  fontSize: 12,
  lineHeight: '18px',
}

export const notificationActionButtonStyle: CSSProperties = { fontWeight: 500 }

export const notificationPrimaryButtonProps = {
  size: 'sm', variant: 'primary', style: notificationActionButtonStyle,
} as const

export const notificationSecondaryButtonProps = {
  size: 'sm', variant: 'outline', style: notificationActionButtonStyle,
} as const
