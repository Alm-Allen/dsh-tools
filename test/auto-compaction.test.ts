import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { installAutoCompaction } from '../src/host/auto-compaction.ts'

describe('DSH 自动压缩', () => {
  it('覆盖已挂载和后续挂载的原生引擎，停用后各自恢复当前预设', async () => {
    const ctx = new Context()
    const start = vi.fn()
    const engine = { name: 'BasicCompactionEngine', apply: (_ctx: Context, config: unknown) => { start(config) } }
    const preset = Object.freeze({ auto: false, thresholdRatio: 0.8 })
    const existing = await ctx.use(engine, preset)
    const implicit = await ctx.use(engine, {})
    const unrelated = await ctx.use({ name: 'other', apply: () => {} }, { auto: true })
    let enabled = false
    const toolbox = await ctx.use(scope => installAutoCompaction(scope, () => enabled))
    await implicit.await()
    expect(implicit.effectiveConfig).toEqual({ auto: false })
    expect(start).toHaveBeenCalledTimes(3)
    expect(unrelated.effectiveConfig).toEqual({ auto: true })

    const advisor = await ctx.use(engine, { auto: true, thresholdRatio: 0.9 })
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
