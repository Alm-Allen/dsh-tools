import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

const AUTHORITY_FORBIDDEN_RE = /[\s/\\@?#]/
const EXPLICIT_LOOPBACK_HOST_RE = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i

function parseStrictOrigin(origin: string): URL | null {
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '' || origin.endsWith('/')) return null
    return parsed
  } catch {
    return null
  }
}

export function isSameOriginMutation(request: IncomingMessage): boolean {
  const host = request.headers.host
  if (typeof host !== 'string' || host === '' || AUTHORITY_FORBIDDEN_RE.test(host)) return false
  const origin = request.headers.origin
  if (origin === undefined || origin === '') return isLoopbackAuthority(host)
  const parsed = parseStrictOrigin(origin)
  return parsed !== null && parsed.host.toLowerCase() === host.toLowerCase()
}

export function isLoopbackAuthority(host: string): boolean {
  if (AUTHORITY_FORBIDDEN_RE.test(host) || !EXPLICIT_LOOPBACK_HOST_RE.test(host)) return false
  try {
    const parsed = new URL(`http://${host}`)
    const hostname = parsed.hostname.toLowerCase()
    return parsed.username === '' && parsed.password === '' && parsed.pathname === '/'
      && (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]')
  } catch {
    return false
  }
}
