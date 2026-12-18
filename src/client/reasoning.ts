export function selectableEfforts(provider: string, reasoning: {
  efforts: readonly { id: string; name: string }[]
  defaultEffort?: string
}) {
  // 与 DSH 一致，官方线路仅在默认关闭推理时提供 off
  if ((provider === 'deepseek-account' || provider === 'deepseek-official') && reasoning.defaultEffort !== 'off') {
    return reasoning.efforts.filter(effort => effort.id !== 'off')
  }
  return reasoning.efforts
}
