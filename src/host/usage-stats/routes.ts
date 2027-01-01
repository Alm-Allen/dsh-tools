import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { sendJson } from '../route-http.ts'
import { isUsageRange, USAGE_STATS_PATH, type UsageRange } from '../../shared/usage-stats.ts'
import type { UsageStatsStore } from './store.ts'

const DEFAULT_USAGE_RANGE: UsageRange = '30d'

function fail(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { ok: false, error: message })
}

/** 只读同源 GET 路由；参数错误或存储失败都走项目通用失败响应。 */
export function registerUsageStatsRoute(ctx: Context, store: Pick<UsageStatsStore, 'query'>): () => void {
  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://dsh.local')
    if (url.pathname !== USAGE_STATS_PATH) {
      fail(response, 404, 'Not Found')
      return
    }
    if (request.method !== 'GET') {
      fail(response, 405, 'Method Not Allowed')
      return
    }
    const rawRange = url.searchParams.get('range')
    if (rawRange !== null && !isUsageRange(rawRange)) {
      fail(response, 400, 'range must be one of 24h, 7d or 30d.')
      return
    }
    try {
      sendJson(response, 200, { ok: true, value: store.query(rawRange ?? DEFAULT_USAGE_RANGE) })
    } catch {
      fail(response, 500, 'Unable to read usage statistics.')
    }
  }
  return ctx.webServer.register({ kind: 'exact', path: USAGE_STATS_PATH, handler })
}
