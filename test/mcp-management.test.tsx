import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { McpManagementSettings, type McpManagementInitialState } from '../src/client/mcp-management/McpManagementSettings.tsx'
import { zh, type McpLocaleKey } from '../src/client/mcp-management/locales.ts'
import { buildMcpServerRows, describeMcpStatus, draftFromMcpRow, emptyMcpServerDraft } from '../src/client/mcp-management/model.ts'
import { createMcpManagementRemote } from '../src/client/mcp-management/remote.ts'

const t = (key: McpLocaleKey, params?: Record<string, string>): string => zh[key].replace(/\{(\w+)\}/g, (match, name: string) => params?.[name] ?? match)

const initialState: McpManagementInitialState = {
  custom: {
    available: true,
    revision: 'rev-1',
    servers: [
      { id: 'mcp-server-alpha', name: 'alpha', state: 'on', inherited: false, raw: { transport: 'streamable-http', url: 'http://127.0.0.1:1234/mcp' } },
      { id: 'mcp-server-beta', name: 'beta', state: 'off', inherited: true, raw: { transport: 'stdio', command: 'node', args: ['server.js'] } },
    ],
  },
  managed: [
    { name: 'alpha', configured: true, status: { state: 'connected', toolCount: 7, connectedAt: 1 } },
    { name: 'gamma', configured: true, status: { state: 'failed', reason: 'load', lastError: 'boom' } },
  ],
}

describe('mcp management model', () => {
  it('merges editable custom server rows with all managed server statuses', () => {
    const rows = buildMcpServerRows(initialState.custom, initialState.managed)
    expect(rows.map(row => row.name)).toEqual(['alpha', 'beta', 'gamma'])
    expect(rows[0]).toMatchObject({ source: 'custom', editable: true, transport: 'streamable-http', endpoint: 'http://127.0.0.1:1234/mcp' })
    expect(rows[0]?.status).toMatchObject({ state: 'connected', toolCount: 7 })
    expect(rows[1]).toMatchObject({ source: 'custom', inherited: true, editable: true, customState: 'off', endpoint: 'node server.js' })
    expect(rows[2]).toMatchObject({ source: 'managed', editable: false, transport: 'unknown' })
  })

  it('describes manager and custom-only states without inventing a tool count', () => {
    expect(describeMcpStatus(buildMcpServerRows(initialState.custom, initialState.managed)[0]!)).toMatchObject({ key: 'stateConnected', params: { count: '7' }, tone: 'ok' })
    expect(describeMcpStatus(buildMcpServerRows(initialState.custom, initialState.managed)[1]!)).toMatchObject({ key: 'stateDisabled', tone: 'muted' })
    expect(describeMcpStatus(buildMcpServerRows(initialState.custom, initialState.managed)[2]!)).toMatchObject({ key: 'stateFailed', params: { message: 'boom' }, tone: 'error' })
  })

  it('reads a server row back into an editable draft, including its credential reference', () => {
    const rows = buildMcpServerRows({ available: true, revision: 'r', servers: [{ id: 'x', name: 'alpha', state: 'on', inherited: false, raw: { transport: 'streamable-http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ${credential:MCP_ALPHA_TOKEN}' }, oauth: { clientId: 'c', scope: 's' } } }] }, [])
    const draft = draftFromMcpRow(rows[0]!)
    expect(draft).toMatchObject({ name: 'alpha', transport: 'streamable-http', url: 'https://example.test/mcp', auth: 'token', tokenRef: 'MCP_ALPHA_TOKEN', clientId: 'c', scope: 's' })
    expect(emptyMcpServerDraft()).toMatchObject({ name: '', transport: 'streamable-http', auth: 'none' })
  })

  it('lists standalone dsh-mcp-client rows as read-only instead of dropping them', () => {
    const rows = buildMcpServerRows(initialState.custom, initialState.managed, [
      { entryId: 'include:mcp-jetbrains', moduleName: '@deepseek-ai/dsh-mcp-client' },
      { entryId: 'include:other', moduleName: '@deepseek-ai/dsh-tool-bash' },
    ])
    const client = rows.find(row => row.name === 'include:mcp-jetbrains')
    expect(client).toMatchObject({ source: 'standalone', editable: false })
    expect(rows.some(row => row.name === 'include:other')).toBe(false)
  })
})

describe('mcp management settings', () => {
  it('renders the unified server list with source labels and actions', () => {
    const html = renderToStaticMarkup(createElement(McpManagementSettings, { t, initialState }))
    expect(html).toContain('MCP 管理')
    expect(html).toContain('共 3 个服务器，1 个已连接')
    expect(html).toContain('alpha')
    expect(html).toContain('gamma')
    expect(html).toContain('自定义服务器')
    expect(html).toContain('其他受管服务器')
    expect(html).toContain('测试连接')
    expect(html).toContain('添加 MCP 服务器')
    expect(html).toContain('已连接 · 7 个工具')
  })
})

describe('mcp management remote', () => {
  it('resolves namespace services by exact name instead of reading them off the gateway', () => {
    let streamThis: unknown
    const streamResult = { value: 'stream' } as never
    const gateway = new Proxy({
      $stream: function (this: unknown): never { streamThis = this; return streamResult },
    }, {
      get(target, prop) {
        if (prop === '$stream') return target.$stream
        throw new Error('cannot get property "' + String(prop) + '" without inject')
      },
    })
    const services: Record<string, unknown> = {
      'remote:mcpManager': { tag: 'manager' },
      'remote:connectors': { tag: 'connectors' },
      'remote:pluginManager': { tag: 'plugins' },
    }
    const requested: string[] = []
    const remote = createMcpManagementRemote(gateway, name => { requested.push(name); return services[name] })
    expect(remote.mcpManager).toBe(services['remote:mcpManager'])
    expect(remote.connectors).toBe(services['remote:connectors'])
    expect(remote.pluginManager).toBe(services['remote:pluginManager'])
    expect(requested).toEqual(['remote:mcpManager', 'remote:connectors', 'remote:pluginManager'])
    expect(remote.$stream!({ name: 'test stream', open: () => (async function* () {})(), ended: () => new Error('ended') })).toBe(streamResult)
    expect(streamThis).toBe(gateway)
  })
})
