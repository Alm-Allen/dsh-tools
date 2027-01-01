import { Context, type Fiber } from '@deepseek-ai/cordis'

const ENGINE = 'BasicCompactionEngine'

function autoEnabled(config: unknown): boolean {
  return (config as { auto?: boolean } | undefined)?.auto ?? true
}

async function syncEngine(fiber: Fiber): Promise<void> {
  await fiber.settle()
  if (fiber.isDisposed || !fiber.committed || fiber.inertia) return

  // 原生引擎只在构造时按 auto 注册监听器，重启时重新求值，不修改预设的原始配置
  const next = fiber.resolveConfig(fiber.rawConfig)
  if (autoEnabled(fiber.effectiveConfig) !== autoEnabled(next)) await fiber.restart()
}

export function installAutoCompaction(ctx: Context, enabled: () => boolean): () => Promise<void> {
  const removeOverride = ctx.on('internal/config', (fiber, next) => {
    const config = next()
    return fiber.runtime?.name === ENGINE ? { ...config, auto: enabled() } : config
  }, { prepend: true })

  // 已打开的会话可能仍绑定旧版预设，必须覆盖所有在用的引擎实例
  const refresh = async () => {
    const updates: Promise<void>[] = []
    for (const runtime of ctx[Context.components].values()) {
      if (runtime.name !== ENGINE) continue
      for (const fiber of runtime.fibers) {
        updates.push(syncEngine(fiber).catch(error => {
          ctx.logger.warn('自动压缩设置未能应用到实例 %s：%s', fiber.id, String(error))
        }))
      }
    }
    await Promise.all(updates)
  }
  const unsubscribe = ctx.on('loader/volatile-update', paths => {
    if (paths.some(([key]) => key === 'autoCompaction')) return refresh()
  })
  void refresh()
  return async () => {
    unsubscribe()
    removeOverride()
    await refresh()
  }
}
