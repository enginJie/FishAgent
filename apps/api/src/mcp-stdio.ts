import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createHttpProxyMcpBackend, registerFishAgentMcpTools } from './mcp-tools.js';

export async function runFishAgentMcpStdio(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const apiBaseUrl = env.FISHAGENT_API_URL?.trim() || 'http://127.0.0.1:8080';
  const apiKey = env.FISHAGENT_API_KEY?.trim();
  if (!apiKey) {
    console.error('FISHAGENT_API_KEY environment variable is required to start FishAgent MCP stdio server.');
    process.exitCode = 1;
    return;
  }

  const server = new McpServer({
    name: 'fishagent-mcp',
    version: '0.3.0',
  });
  const backend = createHttpProxyMcpBackend({ apiBaseUrl, apiKey });
  registerFishAgentMcpTools(server, backend);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[fishagent-mcp] stdio server connected -> ${apiBaseUrl}`);
}

const isDirectEntry = process.argv[1]?.endsWith('mcp-stdio.js') || process.argv[1]?.endsWith('mcp-stdio.ts');
if (isDirectEntry) {
  runFishAgentMcpStdio().catch((error) => {
    console.error('[fishagent-mcp] fatal error:', error);
    process.exit(1);
  });
}
