import { describe, expect, it } from 'vitest'
import { canonicalAdvisorModel, isSameAdvisorModel } from '../src/shared/advisor-model-match.ts'

describe('advisor model identity', () => {
  it.each([
    ['claude-sonnet-4-5', 'anthropic/claude-4.5-sonnet-20250929'],
    ['claude-3-5-sonnet-20241022', 'us.anthropic.claude-3-5-sonnet-v1:0'],
    ['claude-opus-4-1-20250805', 'claude-4.1-opus'],
    ['ClaudeSonnet4.5', 'claude-sonnet-4-5'],
    ['ClaudeOpus4.1', 'claude-opus-4-1'],
    ['gpt-4o', 'openai/gpt4o'],
    ['gpt-4.1-mini', 'GPT-4-1-MINI-2025-04-14'],
    ['gpt-5.1-codex', 'gpt-5-1-codex'],
    ['chatgpt-4o-latest', 'gpt-4o'],
    ['gemini-2.5-pro', 'models/gemini-2.5-pro-preview-06-05'],
    ['gemini-2.5-flash-lite-preview-06-17', 'gemini-2.5-flash-lite'],
    ['gemini-2.5-flash-thinking-exp-01-21', 'gemini-2.5-flash'],
    ['deepseek-v3.1', 'DeepSeek-V3-1-2025-08-21'],
    ['deepseek-v3.2-exp', 'deepseek-v3.2'],
    ['deepseek-r1-0528', 'deepseek-r1'],
    ['qwen3-max', 'Qwen/Qwen3-Max'],
    ['qwen3-235b-a22b-instruct-2507', 'qwen3-235b-a22b-instruct'],
    ['kimi-k2-0711-preview', 'kimi-k2'],
    ['o3-mini', 'openai/o3-mini-high'],
    ['grok-4', 'x-ai/grok-4-0709'],
    ['Some_Model-4.5', 'some-model-45'],
    ['模型-一', '模型一'],
  ])('maps %s and %s to the same model', (left, right) => {
    expect(isSameAdvisorModel(left, right)).toBe(true)
    expect(canonicalAdvisorModel(left)).toBe(canonicalAdvisorModel(right))
  })

  it.each([
    ['claude-opus-4-1', 'claude-opus-4'],
    ['claude-sonnet-4-5', 'claude-sonnet-4'],
    ['ClaudeSonnet4.5', 'ClaudeOpus4.1'],
    ['模型一', '模型二'],
    ['claude-3-5-sonnet', 'claude-3-7-sonnet'],
    ['gpt-4o', 'gpt-4o-mini'],
    ['gpt-5.1', 'gpt-5.1-codex'],
    ['gpt-5.1', 'gpt-5.2'],
    ['gpt-4.1', 'gpt-4.10'],
    ['gemini-2.5-pro', 'gemini-2.5-flash'],
    ['deepseek-r1', 'deepseek-v3'],
    ['qwen3-max', 'qwen3-coder'],
    ['o3-mini', 'o4-mini'],
    ['model-alpha', 'model-beta'],
    ['foo-latest', 'foo'],
  ])('keeps %s and %s distinct', (left, right) => {
    expect(isSameAdvisorModel(left, right)).toBe(false)
  })

  it('does not treat missing or empty model names as a match', () => {
    expect(isSameAdvisorModel(null, 'gpt-5')).toBe(false)
    expect(isSameAdvisorModel(undefined, undefined)).toBe(false)
    expect(isSameAdvisorModel('', '')).toBe(false)
    expect(isSameAdvisorModel('   ', '   ')).toBe(false)
    expect(canonicalAdvisorModel('---')).toBe('')
  })
})