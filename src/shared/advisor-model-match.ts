const MODEL_FAMILY_ALIASES: Readonly<Record<string, string>> = {
  chatgpt: 'gpt',
  moonshotai: 'kimi',
  moonshot: 'kimi',
  zhipu: 'glm',
  zai: 'glm',
}

const MODEL_FAMILIES = [
  'claude', 'gpt', 'gemini', 'gemma', 'deepseek', 'grok', 'qwen', 'glm', 'kimi', 'mistral', 'llama',
  'ernie', 'hunyuan', 'doubao', 'minimax', 'step', 'nova', 'mimo', 'longcat', 'sonar', 'nemotron',
  'ling', 'solar', 'jamba', 'granite', 'pangu', 'phi', 'command',
]
const MODEL_FAMILY_PATTERN = new RegExp([...new Set([...MODEL_FAMILIES, ...Object.keys(MODEL_FAMILY_ALIASES)])]
  .sort((left, right) => right.length - left.length).join('|') + '|o[1-9]\\d*', 'g')

// 仅对能识别的模型家族剥离日期、修订号和渠道档位后缀，未知模型只统一大小写与分隔符
const MODEL_SUFFIX_PATTERNS = [
  /(?:[-_.](?:19|20)\d{2}(?:[-_.]?\d{2}){1,2}|[-_.](?:19|20)\d{6})(?:[-_.]v\d+(?:[:.]\d+)?)?$/,
  /(?:[-_.](?:preview|exp|experimental|beta|thinking))+?(?:[-_.](?:0?[1-9]|1[0-2]))?[-_.](?:0?[1-9]|[12]\d|3[01])$/,
  /[-_.](?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/,
  /[-_.]2\d(?:0[1-9]|1[0-2])$/,
  /[-_.]v\d+:\d+$/,
  /[-_.](?:latest|preview|beta|experimental|exp|thinking|nonthinking|nothinking|reasoning|high|medium|low|xhigh|minimal|free|online|search|web|stable)$/,
  /[-_.]\d+(?:\.\d+)?[mk]$/,
]
const MODEL_SUFFIX_WORDS = new Set([
  'latest', 'preview', 'beta', 'experimental', 'exp', 'thinking', 'nonthinking', 'nothinking',
  'reasoning', 'high', 'medium', 'low', 'xhigh', 'minimal', 'free', 'online', 'search', 'web', 'stable',
])

function compactModelName(raw: string): string {
  return raw.replace(/[^\p{L}\p{N}]/gu, '')
}

function findModelFamily(raw: string): { index: number; text: string } | undefined {
  MODEL_FAMILY_PATTERN.lastIndex = 0
  for (let match = MODEL_FAMILY_PATTERN.exec(raw); match !== null; match = MODEL_FAMILY_PATTERN.exec(raw)) {
    const before = match.index === 0 ? '' : raw[match.index - 1]!
    const after = raw[match.index + match[0].length] ?? ''
    if (before !== '' && /[\p{L}\p{N}]/u.test(before)) continue
    if (after !== '' && /\p{L}/u.test(after)) continue
    return { index: match.index, text: match[0] }
  }
  return undefined
}

/**
 * 将模型 ID 归一成与供应商无关的身份串，只用于比较，不用于实际路由。
 * 支持大小写、常见分隔符、渠道前后缀和日期修订差异；不同版本、规格及参数规模保留区分。
 */
export function canonicalAdvisorModel(model: string): string {
  let raw = model.trim().toLowerCase()
  if (raw === '') return ''
  raw = raw.replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/\s+/g, '-').replace(/@/g, '-')
  const slash = raw.lastIndexOf('/')
  if (slash >= 0) raw = raw.slice(slash + 1)
  // Claude 的供应商常把规格直接拼在家族名后，例如 ClaudeSonnet4.5
  raw = raw.replace(/(^|[^\p{L}\p{N}])claude(?=(?:sonnet|opus|haiku))/gu, '$1claude-')
  if (findModelFamily(raw) === undefined) return compactModelName(raw)

  let previous = ''
  while (raw !== previous) {
    previous = raw
    for (const pattern of MODEL_SUFFIX_PATTERNS) raw = raw.replace(pattern, '')
  }
  if (raw === '') return ''
  const found = findModelFamily(raw)
  if (found === undefined) return compactModelName(raw)
  const family = MODEL_FAMILY_ALIASES[found.text] ?? found.text
  const rest = raw.slice(found.index + found.text.length)
  if (family === 'claude') {
    // Claude 常见“规格在版本前/后”两种词序；规格排序后按原数字顺序拼出版本
    const variants = (rest.match(/[a-z]+/g) ?? []).filter(token => !MODEL_SUFFIX_WORDS.has(token)).sort()
    const version = (rest.match(/\d+/g) ?? []).join('')
    return [family, ...variants, version].filter(Boolean).join('-')
  }
  return compactModelName(family + rest)
}

export function isSameAdvisorModel(left: string | null | undefined, right: string | null | undefined): boolean {
  if (left === null || left === undefined || right === null || right === undefined) return false
  const leftIdentity = canonicalAdvisorModel(left)
  return leftIdentity !== '' && leftIdentity === canonicalAdvisorModel(right)
}