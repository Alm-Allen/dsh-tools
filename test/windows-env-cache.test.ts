import { describe, expect, it, vi } from 'vitest'
import type { WindowsEnvironmentWatchCallbacks } from '../src/host/windows-env-watch.ts'
import { createWindowsEnvironmentCache } from '../src/host/windows-env-cache.ts'

const signal = new AbortController().signal

describe('Windows environment snapshot cache', () => {
  it('falls back to one read per run_code token while the watcher is not ready', async () => {
    const read = vi.fn(async () => ({ NPM_TOKEN: 'secret' }))
    const cache = createWindowsEnvironmentCache({ spawn: vi.fn() } as never, {
      read,
      watch: () => () => undefined,
    })
    const first = Symbol('run-code-1') as never
    const second = Symbol('run-code-2') as never
    await cache.read(signal, first)
    await cache.read(signal, first)
    expect(read).toHaveBeenCalledTimes(1)
    await cache.read(signal, second)
    expect(read).toHaveBeenCalledTimes(2)
    await cache.read(signal)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('serves one shared snapshot while the registry watcher is ready and rereads after invalidation', async () => {
    let callbacks: WindowsEnvironmentWatchCallbacks | undefined
    const stopWatcher = vi.fn()
    const read = vi.fn(async () => ({ NPM_TOKEN: 'secret' }))
    const cache = createWindowsEnvironmentCache({ spawn: vi.fn() } as never, {
      read,
      watch: (_subprocess, handlers) => { callbacks = handlers; return stopWatcher },
    })

    await cache.read(signal)
    await cache.read(signal)
    expect(read).toHaveBeenCalledTimes(2)

    callbacks?.onReady()
    await cache.read(signal)
    await cache.read(signal)
    expect(read).toHaveBeenCalledTimes(3)

    callbacks?.onChange()
    await cache.read(signal)
    expect(read).toHaveBeenCalledTimes(4)

    callbacks?.onUnavailable()
    await cache.read(signal)
    await cache.read(signal)
    expect(read).toHaveBeenCalledTimes(6)

    cache.dispose()
    expect(stopWatcher).toHaveBeenCalledTimes(1)
  })

  it('drops a read that completed after an invalidation', async () => {
    let callbacks: WindowsEnvironmentWatchCallbacks | undefined
    const pending: Array<(value: { NPM_TOKEN: string }) => void> = []
    const read = vi.fn(() => new Promise<{ NPM_TOKEN: string }>((resolve) => { pending.push(resolve) }))
    const cache = createWindowsEnvironmentCache({ spawn: vi.fn() } as never, {
      read,
      watch: (_subprocess, handlers) => { callbacks = handlers; return () => undefined },
    })
    callbacks?.onReady()
    const first = cache.read(signal)
    await Promise.resolve()
    callbacks?.onChange()
    const second = cache.read(signal)
    await Promise.resolve()
    expect(read).toHaveBeenCalledTimes(2)
    pending[0]?.({ NPM_TOKEN: 'old' })
    await first
    pending[1]?.({ NPM_TOKEN: 'new' })
    expect(await second).toEqual({ NPM_TOKEN: 'new' })
    expect(await cache.read(signal)).toEqual({ NPM_TOKEN: 'new' })
    expect(read).toHaveBeenCalledTimes(2)
  })
})
