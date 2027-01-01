import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createNotificationCenter } from '../src/client/notifications/center.ts'
import { AdvisorInjectionStore } from '../src/host/advisor/context-injection-store.ts'
import { AdvisorSelectionStore } from '../src/host/advisor/selection-store.ts'
import { ReasoningSeedSessionStore } from '../src/host/seed/session-store.ts'

const files: string[] = []
afterEach(async () => { await Promise.all(files.splice(0).map(file => fs.unlink(file).catch(() => undefined))) })

describe('workspace/session-deleted cleanup', () => {
  it('removes reasoning seed overrides for confirmed deleted session ids', async () => {
    const file = path.join(os.tmpdir(), `dsh-tools-seed-deleted-${process.pid}-${Date.now()}.json`)
    files.push(file)
    const store = new ReasoningSeedSessionStore(file)
    await store.setEnabled('deleted', false, true)
    await store.setEnabled('kept', false, true)
    await store.forget(['deleted'])
    expect(await store.enabledAsync('deleted', true)).toBe(true)
    expect(await store.enabledAsync('kept', true)).toBe(false)
    expect(await new ReasoningSeedSessionStore(file).enabledAsync('deleted', true)).toBe(true)
  })

  it('removes advisor switches, consultation history, and injection checkpoints', async () => {
    const selectionFile = path.join(os.tmpdir(), `dsh-tools-advisor-deleted-${process.pid}-${Date.now()}.json`)
    const injectionFile = path.join(os.tmpdir(), `dsh-tools-advisor-injection-deleted-${process.pid}-${Date.now()}.json`)
    files.push(selectionFile, injectionFile)
    const selections = new AdvisorSelectionStore(() => ({ enabled: false, selection: null, timeoutMs: 1000, maxRetries: 0 }), selectionFile)
    await selections.update('deleted', { enabled: true })
    await selections.update('kept', { enabled: true })
    await selections.forget(['deleted'])
    expect((await selections.state('deleted')).enabled).toBe(false)
    expect((await selections.state('kept')).enabled).toBe(true)
    const injections = new AdvisorInjectionStore(injectionFile)
    await injections.record('deleted', { childId: 'child', messageIds: ['m'], toolCallIds: [] })
    await injections.record('kept', { childId: 'child', messageIds: ['m'], toolCallIds: [] })
    await injections.forget(['deleted'])
    expect(await injections.state('deleted')).toBeUndefined()
    expect(await injections.state('kept')).toEqual({ childId: 'child', messageIds: ['m'], toolCallIds: [] })
  })

  it('dismisses notification center records and bubbles for deleted session ids', () => {
    const center = createNotificationCenter()
    center.publish({ id: 'turn:deleted', source: 'turn', title: 'Done', message: 'x', action: { type: 'open-session', sessionId: 'deleted' } })
    center.publish({ id: 'turn:kept', source: 'turn', title: 'Done', message: 'x', action: { type: 'open-session', sessionId: 'kept' } })
    center.publishBubble({ id: 'pending:deleted', source: 'pending', title: 'Question', message: 'x', bubble: { question: { sessionId: 'deleted', key: 'q', questions: [{ id: 'a', question: 'A' }] } } })
    center.dismissSessions(['deleted'])
    expect(center.getSnapshot().map(record => record.id)).toEqual(['turn:kept'])
    expect(center.getBubbleSnapshot()).toEqual([])
  })
})
