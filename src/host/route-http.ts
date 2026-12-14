import type { IncomingMessage, ServerResponse } from 'node:http'

export const MAX_ROUTE_BODY_BYTES = 64 * 1024

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

export async function readRequestJsonObject(request: IncomingMessage, maxBytes: number = MAX_ROUTE_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > maxBytes) throw new Error('Request body is too large.')
    chunks.push(buffer)
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('A JSON object is required.')
  return parsed as Record<string, unknown>
}
