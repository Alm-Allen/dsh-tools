/**
 * Ordered model-to-brand rules copied from the dsh-claude-style reference
 * project (packages/client/data/model-descriptions.json, brands.models).
 *
 * A model id is tried first, then its display name when the two differ. The
 * first matching rule wins: broad rules sit below the narrow ones. Reseller
 * providers never pick a brand because only the model's own identity is read.
 */
import type { BrandMarkKey } from './brand-svg.ts'

export interface ModelBrandRule {
  re: RegExp
  mark: BrandMarkKey
}

export const MODEL_BRAND_RULES: ReadonlyArray<ModelBrandRule> = [
  { re: new RegExp("sensenova", 'i'), mark: "sensenova" },
  { re: new RegExp("(^|[^a-z0-9])scnet($|-)", 'i'), mark: "scnet" },
  { re: new RegExp("deepseek", 'i'), mark: "deepseek" },
  { re: new RegExp("^(?!.*distill).*claude", 'i'), mark: "claude" },
  { re: new RegExp("gpt|(^|[^a-z0-9])o[1-9](-|$)|(^|[^a-z0-9])codex($|-)", 'i'), mark: "openai" },
  { re: new RegExp("nano-?banana", 'i'), mark: "nanobanana" },
  { re: new RegExp("gemma", 'i'), mark: "gemma" },
  { re: new RegExp("gemini", 'i'), mark: "gemini" },
  { re: new RegExp("glm", 'i'), mark: "zai" },
  { re: new RegExp("(^|[^a-z0-9])kimi($|[^a-z]|k\\d)|(^|[^a-z0-9])k3([._p-]?\\d)?($|-)", 'i'), mark: "kimi" },
  { re: new RegExp("qwen|(^|[^a-z0-9])qwq($|[^a-z0-9])", 'i'), mark: "qwen" },
  { re: new RegExp("step", 'i'), mark: "stepfun" },
  { re: new RegExp("minimax|(^|[:/])m[23]($|[._-])", 'i'), mark: "minimax" },
  { re: new RegExp("muse-(spark|ember|glimmer)|llama", 'i'), mark: "meta" },
  { re: new RegExp("celeris", 'i'), mark: "celestoai" },
  { re: new RegExp("mercury|inception", 'i'), mark: "inception" },
  { re: new RegExp("grok", 'i'), mark: "grok" },
  { re: new RegExp("doubao|seed|volc", 'i'), mark: "bytedance" },
  { re: new RegExp("ernie", 'i'), mark: "baidu" },
  { re: new RegExp("hunyuan|(^|[^a-z0-9])hy(\\d|-?mt)", 'i'), mark: "tencent" },
  { re: new RegExp("mistral|magistral|codestral|devstral|ministral|pixtral|voxtral|mixtral", 'i'), mark: "mistral" },
  { re: new RegExp("north|command-?[ar]|cohere", 'i'), mark: "cohere" },
  { re: new RegExp("phi-?\\d|(^|[^a-z0-9])mai-?code", 'i'), mark: "microsoft" },
  { re: new RegExp("(^|[^a-z0-9])nova(-|$)", 'i'), mark: "nova" },
  { re: new RegExp("mimo", 'i'), mark: "xiaomimimo" },
  { re: new RegExp("longcat", 'i'), mark: "longcat" },
  { re: new RegExp("sonar|perplexity", 'i'), mark: "perplexity" },
  { re: new RegExp("(^|[^a-z0-9])beam($|[^a-z0-9])", 'i'), mark: "reflection" },
  { re: new RegExp("nemotron", 'i'), mark: "nvidia" },
  { re: new RegExp("(^|[^a-z0-9])(ling[._-]?\\d|bailing|ant-?ling)", 'i'), mark: "ling" },
  { re: new RegExp("(^|[^a-z0-9])solar($|[^a-z0-9])", 'i'), mark: "upstage" },
  { re: new RegExp("(^|[^a-z0-9])lfm\\d?($|[^a-z0-9])", 'i'), mark: "liquid" },
  { re: new RegExp("jamba|(^|[^a-z0-9])ai21($|[^a-z0-9])", 'i'), mark: "ai21" },
  { re: new RegExp("^(?!.*(muse|codex)).*(^|[^a-z0-9])spark([._-]?x|\\d|-(lite|pro|max|ultra|4|v\\d)|$)", 'i'), mark: "spark" },
  { re: new RegExp("granite", 'i'), mark: "ibm" },
  { re: new RegExp("openpangu|(^|[^a-z0-9])pangu($|[^a-z0-9])", 'i'), mark: "huawei" },
  { re: new RegExp("(^|[^a-z0-9])fugu($|[^a-z0-9])|sakana", 'i'), mark: "sakana" },
  { re: new RegExp("kat-?coder|kwaikat", 'i'), mark: "kwaikat" },
  { re: new RegExp("(^|[^a-z0-9])inkling($|[^a-z0-9])", 'i'), mark: "thinkingmachines" },
  { re: new RegExp("apodex", 'i'), mark: "apodex" },
  { re: new RegExp("motif", 'i'), mark: "motif" },
]

