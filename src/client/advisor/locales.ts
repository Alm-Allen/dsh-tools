export const NS_ADVISOR = 'dsh-tools-advisor'

export const zh = {
  label: '顾问',
  switchHint: '只影响当前对话。咨询时发送可见对话和工具交互，不含思考。顾问单独计费。',
  sameModelDisabled: '与主会话同模型，已自动禁用',
  openSettings: '在插件配置页设置顾问模型和思考强度',
  switchMismatch: '顾问开关没有按预期保存，请重试。',
  model: '顾问模型',
  reasoning: '推理等级',
  off: '已关闭',
  none: '未选择',
  defaultReasoning: '模型默认',
  loadingSummary: '读取中…',
  unavailableSummary: '暂不可用',
  failed: '顾问设置保存失败：{message}',
}

export type AdvisorLocaleKey = keyof typeof zh

export const en: Record<AdvisorLocaleKey, string> = {
  label: 'Advisor',
  switchHint: 'Applies to this conversation only. Consultations include visible messages and tool interactions, not reasoning. Billed separately.',
  sameModelDisabled: 'Same model as this conversation; disabled',
  openSettings: 'Set the advisor model and reasoning effort on the plugin settings page',
  switchMismatch: 'The advisor switch was not saved as expected. Try again.',
  model: 'Advisor model',
  reasoning: 'Reasoning effort',
  off: 'Off',
  none: 'Not selected',
  defaultReasoning: 'Model default',
  loadingSummary: 'Loading…',
  unavailableSummary: 'Unavailable',
  failed: 'Could not save advisor settings: {message}',
}

export const dictionaries = { zh, en }
