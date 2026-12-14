export const NS_SEED = 'dsh-tools-seed'
export const zh = {
  seedTitle: '精简思考',
  seedDescription: '在带工具的请求前插入固定的笔记式思考示范。只影响之后的请求，不写入会话。',
  seedFailed: '这个 Session 的开关没有保存成功。',
  seedUnavailable: '当前宿主无法读写这个 Session 的思考种子设置。',
}
export type SeedLocaleKey = keyof typeof zh
export const en: Record<SeedLocaleKey, string> = {
  seedTitle: 'Condensed reasoning',
  seedDescription: 'Insert fixed note-style reasoning demonstrations before requests that carry tools. Later requests only; nothing is written to the session.',
  seedFailed: 'This Session\'s switch was not saved.',
  seedUnavailable: 'This host cannot read or write the reasoning seed setting for this Session.',
}
export const dictionaries = { zh, en }
