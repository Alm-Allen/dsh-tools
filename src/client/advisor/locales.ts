export const NS_ADVISOR = 'dsh-tools-advisor'

export const zh = {
  label: '顾问',
  model: '顾问模型',
  reasoning: '推理等级',
  off: '已关闭',
  none: '未选择',
  defaultReasoning: '模型默认',
  privacy: '只影响当前对话。开启后，当前对话、截断后的工具结果和支持的图片会发送给顾问模型，并产生独立用量。',
  loading: '正在加载顾问设置…',
  loadingSummary: '读取中…',
  loadingModels: '正在加载模型…',
  unavailable: '顾问设置暂时不可用，请稍后重试。',
  unavailableSummary: '暂不可用',
  search: '搜索顾问模型',
  empty: '当前没有可用模型。',
  failed: '顾问设置保存失败：{message}',
}

export type AdvisorLocaleKey = keyof typeof zh

export const en: Record<AdvisorLocaleKey, string> = {
  label: 'Advisor',
  model: 'Advisor model',
  reasoning: 'Reasoning effort',
  off: 'Off',
  none: 'Not selected',
  defaultReasoning: 'Model default',
  privacy: 'Applies to this conversation only. When on, this conversation, truncated tool results, and supported images are sent to the advisor model and billed separately.',
  loading: 'Loading advisor settings…',
  loadingSummary: 'Loading…',
  loadingModels: 'Loading models…',
  unavailable: 'Advisor settings are temporarily unavailable. Try again later.',
  unavailableSummary: 'Unavailable',
  search: 'Search advisor models',
  empty: 'No models are currently available.',
  failed: 'Could not save advisor settings: {message}',
}

export const dictionaries = { zh, en }
