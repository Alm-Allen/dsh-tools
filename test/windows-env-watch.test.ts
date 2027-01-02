import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { startWindowsEnvironmentWatcher } from '../src/host/windows-env-watch.ts'

afterEach(() => { vi.useRealTimers() })

function reader(text: () => string) {
  return { readFrom: (offset: number) => {
    const all = text()
    return { text: all.slice(offset), nextOffset: Buffer.byteLength(all), lossy: false }
  } }
}

describe('Windows environment registry watcher', () => {
  it('reports ready once, reports changes, and terminates the helper on stop', () => {
    vi.useFakeTimers()
    let text = ''
    const done = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
    const terminate = vi.fn()
    const handle = {
      done: done.promise,
      collected: { stdout: reader(() => text), stderr: reader(() => '') },
      terminate,
      waitForExit: vi.fn(async () => true),
    } as unknown as SubprocessHandle
    const spawn = vi.fn((_spec: SubprocessSpawnSpec) => handle)
    const callbacks = { onReady: vi.fn(), onChange: vi.fn(), onUnavailable: vi.fn() }
    const stop = startWindowsEnvironmentWatcher({ spawn }, callbacks)
    const spec = spawn.mock.calls[0]?.[0]
    expect(spec?.argv).toContain('-EncodedCommand')
    expect(spec?.argv[0]).toMatch(/powershell[.]exe$/i)

    text = 'watching\r\n'
    vi.advanceTimersByTime(50)
    expect(callbacks.onReady).toHaveBeenCalledTimes(1)

    text += 'changed\r\n'
    vi.advanceTimersByTime(50)
    expect(callbacks.onChange).toHaveBeenCalledTimes(1)

    stop()
    expect(spec?.signal?.aborted).toBe(true)
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('reports unavailable when the helper cannot start or exits unexpectedly', async () => {
    const callbacks = { onReady: vi.fn(), onChange: vi.fn(), onUnavailable: vi.fn() }
    const throwing = vi.fn(() => { throw new Error('spawn failed') })
    startWindowsEnvironmentWatcher({ spawn: throwing }, callbacks)
    expect(callbacks.onUnavailable).toHaveBeenCalledTimes(1)

    const done = Promise.withResolvers<{ exitCode: number | null; signal: NodeJS.Signals | null }>()
    const handle = {
      done: done.promise,
      collected: { stdout: reader(() => ''), stderr: reader(() => '') },
      terminate: vi.fn(),
      waitForExit: vi.fn(async () => true),
    } as unknown as SubprocessHandle
    startWindowsEnvironmentWatcher({ spawn: vi.fn(() => handle) }, callbacks)
    done.resolve({ exitCode: 1, signal: null })
    await Promise.resolve()
    expect(callbacks.onUnavailable).toHaveBeenCalledTimes(2)
  })
})
