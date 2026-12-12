import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createDirectMcpBackend } from './mcp-backend-direct.js';
import { createHttpProxyMcpBackend } from './mcp-backend-http.js';
import { registerCatalogMcpTools } from './mcp-tools-catalog.js';
import { registerOpsAndMarketMcpTools } from './mcp-tools-ops.js';
import type { FishAgentMcpBackend, McpToolCallMeta } from './mcp-types.js';

export type { FishAgentMcpBackend, McpToolCallMeta };
export { createDirectMcpBackend, createHttpProxyMcpBackend };

export function registerFishAgentMcpTools(server: McpServer, backend: FishAgentMcpBackend): void {
  registerOpsAndMarketMcpTools(server, backend);
  registerCatalogMcpTools(server, backend);
}
