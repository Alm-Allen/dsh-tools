/** Web routes for the per-session switch and the global model filter. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { ROUTE_PREFIX } from '../../compat.ts'
import { isSameOriginMutation } from '../same-origin.ts'
import { readRequestJsonObject, sendJson } from '../route-http.ts'
import { REASONING_SEED_MODELS_PATH } from '../../shared/seed-contracts.ts'
import { readReasoningSeedModels, type ReasoningSeedCatalogReader } from './model-catalog.ts'
import {
  isReasoningSeedModelId,
  isReasoningSeedSessionId,
  type ReasoningSeedSessionStore,
} from './session-store.ts'

const PATH = `${ROUTE_PREFIX}/reasoning-seed`

function fail(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { ok: false, error: message })
}

/**
 * Serve GET/POST for one Session's seed preference.
 *
 * GET is read-only and has no side effect; POST is a same-origin mutation and
 * writes the durable override. The route exists because DSH has no
 * session-scoped config form, while the model-menu slot does carry `sessionId`.
 */
export function registerReasoningSeedRoutes(
  ctx: Context,
  store: ReasoningSeedSessionStore,
  defaultEnabled: () => boolean,
): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== PATH) {
      fail(response, 404, 'Not Found')
      return
    }
    if (request.method === 'GET') {
      const sessionId = url.searchParams.get('sessionId') ?? ''
      if (!isReasoningSeedSessionId(sessionId)) {
        fail(response, 400, 'A valid sessionId is required.')
        return
      }
      const status = await store.status(sessionId.trim(), defaultEnabled())
      sendJson(response, 200, { ok: true, value: { sessionId: sessionId.trim(), ...status } })
      return
    }
    if (request.method !== 'POST') {
      fail(response, 405, 'Method Not Allowed')
      return
    }
    if (!isSameOriginMutation(request)) {
      fail(response, 403, 'Cross-origin request rejected.')
      return
    }
    let body: Record<string, unknown>
    try {
      body = await readRequestJsonObject(request)
    } catch {
      fail(response, 400, 'Malformed JSON request.')
      return
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (!isReasoningSeedSessionId(sessionId) || typeof body.enabled !== 'boolean') {
      fail(response, 400, 'sessionId must be a valid id and enabled must be boolean.')
      return
    }
    try {
      const status = await store.setEnabled(sessionId.trim(), body.enabled, defaultEnabled())
      sendJson(response, 200, { ok: true, value: { sessionId: sessionId.trim(), ...status } })
    } catch (error) {
      fail(response, 500, error instanceof Error ? error.message : String(error))
    }
  }

  return ctx.webServer.register({ kind: 'exact', path: PATH, handler })
}

/** Serve the plugin page's model filter: read the live catalog and save disabled ids. */
export function registerReasoningSeedModelRoutes(
  ctx: Context,
  store: ReasoningSeedSessionStore,
  catalog: ReasoningSeedCatalogReader,
): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== REASONING_SEED_MODELS_PATH) {
      fail(response, 404, 'Not Found')
      return
    }
    try {
      if (request.method === 'GET') {
        const [snapshot, disabledModelIds] = await Promise.all([
          readReasoningSeedModels(catalog),
          store.disabledModels(),
        ])
        sendJson(response, 200, { ok: true, value: { ...snapshot, disabledModelIds } })
        return
      }
      if (request.method !== 'POST') {
        fail(response, 405, 'Method Not Allowed')
        return
      }
      if (!isSameOriginMutation(request)) {
        fail(response, 403, 'Cross-origin request rejected.')
        return
      }
      let body: Record<string, unknown>
      try {
        body = await readRequestJsonObject(request, 512 * 1024)
      } catch {
        fail(response, 400, 'Malformed JSON request.')
        return
      }
      const values = body.disabledModelIds
      if (!Array.isArray(values) || !values.every(isReasoningSeedModelId)) {
        fail(response, 400, 'disabledModelIds must be an array of model ids.')
        return
      }
      const disabledModelIds = await store.setDisabledModels(values)
      sendJson(response, 200, { ok: true, value: { disabledModelIds } })
    } catch (error) {
      fail(response, 500, error instanceof Error ? error.message : String(error))
    }
  }

  return ctx.webServer.register({ kind: 'exact', path: REASONING_SEED_MODELS_PATH, handler })
}
