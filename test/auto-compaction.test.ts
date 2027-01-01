import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { installAutoCompaction } from '../src/host/auto-compaction.ts'

describe('DSH 自动压缩', () => {
  it('覆盖已挂载和后续挂载的原生引擎，停用后各自恢复当前预设', async () => {
    const ctx = new Context()
    const start = vi.fn()
    const engine = { name: 'BasicCompactionEngine', apply: (_ctx: Context, config: unknown) => { start(config) } }
    const preset = Object.freeze({ auto: false, thresholdRatio: 0.8 })
    const existing = ctx.use(engine, preset)
    const implicit = ctx.use(engine, {})
    const unrelated = ctx.use({ name: 'other', apply: () => {} }, { auto: true })
    await existing
    await implicit
    await unrelated
    let enabled = false
    const toolbox = ctx.use(scope => installAutoCompaction(scope, () => enabled))
    await toolbox
    await implicit
    expect(implicit.effectiveConfig).toEqual({ auto: false })
    expect(start).toHaveBeenCalledTimes(3)
    expect(unrelated.effectiveConfig).toEqual({ auto: true })

    const advisor = ctx.use(engine, { auto: true, thresholdRatio: 0.9 })
    await advisor
    expect(advisor.effectiveConfig).toEqual({ auto: false, thresholdRatio: 0.9 })
    const commit = vi.fn()
    ctx.on('internal/commit', commit)
    for (enabled of [true, false, true]) {
      await ctx.parallel('loader/volatile-update', [['autoCompaction']])
      expect(existing.effectiveConfig).toEqual({ auto: enabled, thresholdRatio: 0.8 })
      expect(implicit.effectiveConfig).toEqual({ auto: enabled })
      expect(advisor.effectiveConfig).toEqual({ auto: enabled, thresholdRatio: 0.9 })
    }
    Object.defineProperty(existing, 'isDisposed', { value: true, configurable: true })
    enabled = false
    await ctx.parallel('loader/volatile-update', [['autoCompaction']])
    expect(existing.effectiveConfig).toEqual({ auto: true, thresholdRatio: 0.8 })
    expect(implicit.effectiveConfig).toEqual({ auto: false })
    Reflect.deleteProperty(existing, 'isDisposed')
    enabled = true
    await ctx.parallel('loader/volatile-update', [['autoCompaction']])
    expect(existing.rawConfig).toBe(preset)
    await advisor.update({ auto: false, thresholdRatio: 0.7 }, true)
    expect(advisor.effectiveConfig).toEqual({ auto: true, thresholdRatio: 0.7 })
    await toolbox.dispose()
    expect(existing.effectiveConfig).toEqual(preset)
    expect(implicit.effectiveConfig).toEqual({ auto: true })
    expect(advisor.effectiveConfig).toEqual({ auto: false, thresholdRatio: 0.7 })
    expect(commit).not.toHaveBeenCalled()
  })
})
