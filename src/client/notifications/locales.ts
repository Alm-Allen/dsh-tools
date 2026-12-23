export const NS_NOTIFICATIONS = 'dsh-tools-notifications'

export const zh = {
  centerTitle: '通知中心',
  empty: '暂无通知',
  clearAll: '全部清除',
  notificationCount: '共 {count} 条通知',
  bell: '通知',
  bellWithNotifications: '通知，{count} 条通知',
  notificationAnnouncement: '新通知：{title}（共 {count} 条）',
  updateNotificationTitle: '插件更新',
  updateNotificationMessage: '{name} 有新版本 {latest}（当前 {installed}）',
}

export type NotificationLocaleKey = keyof typeof zh

export const en: Record<NotificationLocaleKey, string> = {
  centerTitle: 'Notification center',
  empty: 'No notifications',
  clearAll: 'Clear all',
  notificationCount: 'Notifications: {count}',
  bell: 'Notifications',
  bellWithNotifications: 'Notifications: {count}',
  notificationAnnouncement: 'New notification: {title} ({count} total)',
  updateNotificationTitle: 'Plugin update',
  updateNotificationMessage: '{name} has an update available: {installed} → {latest}',
}

export const dictionaries = { zh, en }
