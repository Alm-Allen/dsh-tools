import type { McpLocaleKey } from './locales.ts'

export interface McpStatusShape {
  readonly state: string
  readonly toolCount?: number
  readonly attempt?: number
  readonly maxAttempts?: number
  readonly lastError?: string
  readonly reason?: string
  readonly [key: string]: unknown
}

export interface McpManagedServerView {
  readonly name: string
  readonly configured: boolean
  readonly status: McpStatusShape
}

export interface McpPluginEntry {
  readonly entryId: string
  readonly moduleName: string
  readonly enabled?: boolean
  readonly fiberPhase?: string | null
}

export interface McpCustomServerView {
  readonly id: string
  readonly name: string
  readonly state: 'on' | 'off' | 'failed'
  readonly error?: string
  readonly raw?: Readonly<Record<string, unknown>>
  readonly inherited: boolean
}

export type McpCustomServersList =
  | { readonly available: false }
  | { readonly available: true; readonly revision: string; readonly servers: readonly McpCustomServerView[] }

export interface McpServerRow {
  readonly key: string
  readonly name: string
  readonly source: 'custom' | 'managed' | 'standalone'
  readonly id?: string
  readonly inherited: boolean
  readonly editable: boolean
  readonly transport: string
  readonly endpoint: string
  readonly status?: McpStatusShape
  readonly customState?: 'on' | 'off' | 'failed'
  readonly customError?: string
  readonly raw?: Readonly<Record<string, unknown>>
}

export type McpStatusTone = 'ok' | 'warn' | 'error' | 'muted'

export interface McpStatusView {
  readonly key: McpLocaleKey
  readonly params?: Readonly<Record<string, string>>
  readonly tone: McpStatusTone
}

export interface McpDraftRow {
  readonly key: string
  readonly value: string
  readonly secret: boolean
  readonly ref?: string | undefined
}

export interface McpServerDraft {
  readonly name: string
  readonly transport: 'streamable-http' | 'stdio'
  readonly url: string
  readonly headers: readonly McpDraftRow[]
  readonly command: string
  readonly args: readonly string[]
  readonly env: readonly McpDraftRow[]
  readonly cwd: string
  readonly auth: 'none' | 'token' | 'oauth'
  readonly token: string
  readonly tokenRef?: string | undefined
  readonly clientId: string
  readonly scope: string
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : undefined
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function mcpEndpointLabel(raw: Readonly<Record<string, unknown>> | undefined): string {
  if (raw === undefined) return ''
  if (raw.transport === 'stdio') {
    const command = textOf(raw.command)
    const args = Array.isArray(raw.args) ? raw.args.map(textOf).filter(Boolean) : []
    return [command, ...args].filter(Boolean).join(' ')
  }
  return textOf(raw.url)
}

export function buildMcpServerRows(
  customList: McpCustomServersList | null,
  managed: readonly McpManagedServerView[],
  pluginEntries: readonly McpPluginEntry[] = [],
): readonly McpServerRow[] {
  const rows: McpServerRow[] = []
  const seenNameSet = new Set<string>()
  for (const server of customList?.available === true ? customList.servers : []) {
    const view = managed.find(item => item.name === server.name)
    rows.push({
      key: `custom:${server.id}`,
      name: server.name,
      source: 'custom',
      id: server.id,
      inherited: server.inherited,
      editable: server.raw !== undefined,
      transport: textOf(server.raw?.transport) || 'unknown',
      endpoint: mcpEndpointLabel(server.raw),
      ...(view === undefined ? {} : { status: view.status }),
      customState: server.state,
      ...(server.error === undefined ? {} : { customError: server.error }),
      ...(server.raw === undefined ? {} : { raw: server.raw }),
    })
    seenNameSet.add(server.name)
  }
  for (const view of managed) {
    if (seenNameSet.has(view.name)) continue
    rows.push({
      key: `managed:${view.name}`,
      name: view.name,
      source: 'managed',
      inherited: false,
      editable: false,
      transport: 'unknown',
      endpoint: '',
      status: view.status,
    })
  }
  for (const entry of pluginEntries) {
    if (entry.moduleName !== '@deepseek-ai/dsh-mcp-client' || seenNameSet.has(entry.entryId)) continue
    rows.push({
      key: `client:${entry.entryId}`,
      name: entry.entryId,
      source: 'standalone',
      inherited: false,
      editable: false,
      transport: 'unknown',
      endpoint: '',
    })
  }
  return rows.sort((left, right) => left.name.localeCompare(right.name) || left.key.localeCompare(right.key))
}

function countParam(value: unknown): string {
  return typeof value === 'number' ? String(value) : '0'
}

export function describeMcpStatus(row: McpServerRow): McpStatusView {
  const status = row.status
  if (status !== undefined) {
    switch (status.state) {
      case 'connected': return { key: 'stateConnected', params: { count: countParam(status.toolCount) }, tone: 'ok' }
      case 'connecting': return { key: 'stateConnecting', params: { attempt: countParam(status.attempt) }, tone: 'warn' }
      case 'reconnecting': return { key: 'stateReconnecting', params: { attempt: countParam(status.attempt), max: countParam(status.maxAttempts) }, tone: 'warn' }
      case 'waiting-credentials': return { key: 'stateWaitingCredentials', tone: 'warn' }
      case 'waiting-authorization': return { key: 'stateWaitingAuthorization', tone: 'warn' }
      case 'failed': return { key: 'stateFailed', params: { message: textOf(status.lastError) || textOf(status.reason) || '—' }, tone: 'error' }
      case 'disabled': return { key: 'stateDisabled', tone: 'muted' }
      case 'closed': return { key: 'stateClosed', tone: 'muted' }
    }
  }
  if (row.customState === 'off') return { key: 'stateDisabled', tone: 'muted' }
  if (row.customState === 'failed') return { key: 'stateFailed', params: { message: row.customError ?? '—' }, tone: 'error' }
  if (row.customState === 'on') return { key: 'stateOn', tone: 'ok' }
  return { key: 'stateUnknown', tone: 'muted' }
}

const SECRET_VALUE = /^\$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/
const BEARER_VALUE = /^Bearer \$\{credential:([A-Za-z_][A-Za-z0-9_]*)\}$/

function draftRows(values: Readonly<Record<string, unknown>>): readonly McpDraftRow[] {
  return Object.entries(values).map(([key, raw]) => {
    const value = textOf(raw)
    const secret = SECRET_VALUE.exec(value)
    return secret === null ? { key, value, secret: false } : { key, value: '', secret: true, ref: secret[1] }
  })
}

export function emptyMcpServerDraft(): McpServerDraft {
  return {
    name: '', transport: 'streamable-http', url: '', headers: [], command: '', args: [], env: [], cwd: '',
    auth: 'none', token: '', clientId: '', scope: '',
  }
}

export function draftFromMcpRow(row: McpServerRow): McpServerDraft | undefined {
  if (row.raw === undefined) return undefined
  const raw = row.raw
  const headers = recordOf(raw.headers) ?? {}
  const authorizationKey = Object.keys(headers).find(key => key.toLowerCase() === 'authorization')
  const bearer = authorizationKey === undefined ? null : BEARER_VALUE.exec(textOf(headers[authorizationKey]))
  const oauth = recordOf(raw.oauth) ?? {}
  const otherHeaders = Object.fromEntries(Object.entries(headers).filter(([key]) => bearer === null || key !== authorizationKey))
  return {
    name: row.name,
    transport: raw.transport === 'stdio' ? 'stdio' : 'streamable-http',
    url: textOf(raw.url),
    headers: draftRows(otherHeaders),
    command: textOf(raw.command),
    args: Array.isArray(raw.args) ? raw.args.map(textOf) : [],
    env: draftRows(recordOf(raw.env) ?? {}),
    cwd: textOf(raw.cwd),
    auth: bearer !== null ? 'token' : raw.oauth !== undefined ? 'oauth' : 'none',
    token: '',
    tokenRef: bearer?.[1],
    clientId: textOf(oauth.clientId),
    scope: textOf(oauth.scope),
  }
}
