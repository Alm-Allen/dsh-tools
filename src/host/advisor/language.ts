export const ADVISOR_LANGUAGES = ['auto', 'zh', 'en', 'ru'] as const
/** @deprecated 旧名保留给从上游搬来的 advisor 代码 */
export const PROGRESS_UPDATE_LANGUAGES = ADVISOR_LANGUAGES
export type ProgressUpdateLanguage = typeof ADVISOR_LANGUAGES[number]
