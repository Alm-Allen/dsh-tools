import type { McpManagementRemote } from './McpManagementSettings.tsx'

export interface McpRemoteGateway {
  readonly $stream?: McpManagementRemote['$stream']
}

export function createMcpManagementRemote(
  gateway: McpRemoteGateway | undefined,
  getService: (name: string) => unknown,
): McpManagementRemote {
  return {
    $stream: gateway?.$stream === undefined
      ? undefined
      : ((options: Parameters<NonNullable<McpManagementRemote['$stream']>>[0]) => gateway.$stream!(options)) as McpManagementRemote['$stream'],
    mcpManager: getService('remote:mcpManager') as McpManagementRemote['mcpManager'],
    connectors: getService('remote:connectors') as McpManagementRemote['connectors'],
    pluginManager: getService('remote:pluginManager') as McpManagementRemote['pluginManager'],
  }
}
