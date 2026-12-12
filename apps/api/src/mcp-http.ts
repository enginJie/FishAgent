import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { extractBearerToken } from './api-key-service.js';
import type { AppRuntime } from './app.js';
import { createIds, failure, writeJson } from './http.js';
import { createDirectMcpBackend, registerFishAgentMcpTools } from './mcp-tools.js';
import { ServiceError, type AuthContext } from './services.js';

export const MCP_HTTP_PATH = '/mcp';

export async function handleMcpHttpRequest(
  runtime: AppRuntime,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const method = (request.method ?? 'GET').toUpperCase();
  const ids = createIds();
  const dummyCtx = {
    requestId: ids.requestId,
    traceId: ids.traceId,
    method,
    path: MCP_HTTP_PATH,
    query: {},
    body: {},
    headers: {},
    cookies: {},
  };

  response.setHeader('Cache-Control', 'no-store');
  if (method === 'OPTIONS') {
    response.statusCode = 204;
    response.end();
    return;
  }

  if (method !== 'POST') {
    response.setHeader('Allow', 'POST, OPTIONS');
    writeJson(response, 405, {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. FishAgent MCP runs in stateless Streamable HTTP mode; use POST /mcp.' },
      id: null,
    });
    return;
  }

  const rawAuthHeader = Array.isArray(request.headers.authorization) ? request.headers.authorization[0] : request.headers.authorization;
  const bearer = extractBearerToken(rawAuthHeader);
  if (!bearer) {
    const body = failure(dummyCtx, 401, 'API_KEY_INVALID', 'Authorization: Bearer fa_live_... API Key is required for /mcp');
    writeJson(response, body.statusCode, body.body);
    return;
  }

  let authContext: AuthContext;
  try {
    const forwarded = Array.isArray(request.headers['x-forwarded-for']) ? request.headers['x-forwarded-for'][0] : request.headers['x-forwarded-for'];
    const clientIp = forwarded?.split(',')[0]?.trim() || request.socket.remoteAddress || undefined;
    const authenticated = await runtime.apiKeys.authenticateBearer(bearer, clientIp);
    const now = new Date().toISOString();
    authContext = {
      admin: authenticated.admin,
      session: {
        id: `apikey:${authenticated.keyId}`,
        adminId: authenticated.admin.id,
        issuedAt: now,
        lastSeenAt: now,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        csrfTokenHash: '',
      },
      csrfToken: '',
      scopes: authenticated.accountScopes,
      authMethod: 'api_key',
      apiKeyId: authenticated.keyId,
      apiKeyPrefix: authenticated.keyPrefix,
      apiKeyScopes: authenticated.scopes,
      restrictedAccountIds: authenticated.restrictedAccountIds,
    };
  } catch (error) {
    const mapped = error instanceof ServiceError ? error : new ServiceError(401, 'API_KEY_INVALID', 'invalid api key');
    if (mapped.statusCode === 429 && mapped.details && typeof (mapped.details as { retryAfterSeconds?: unknown }).retryAfterSeconds === 'number') {
      response.setHeader('Retry-After', String((mapped.details as { retryAfterSeconds: number }).retryAfterSeconds));
    }
    const body = failure(dummyCtx, mapped.statusCode, mapped.code, mapped.message, mapped.details);
    writeJson(response, body.statusCode, body.body);
    return;
  }

  const server = new McpServer({
    name: 'fishagent-mcp',
    version: '0.3.0',
  });
  const backend = createDirectMcpBackend(runtime, authContext, ids.traceId);
  registerFishAgentMcpTools(server, backend);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  const cleanup = () => {
    void transport.close().catch(() => undefined);
    void server.close().catch(() => undefined);
  };
  response.once('close', cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(request, response);
  } catch (error) {
    cleanup();
    if (!response.headersSent) {
      writeJson(response, 500, {
        jsonrpc: '2.0',
        error: { code: -32603, message: error instanceof Error ? error.message : 'Internal MCP server error' },
        id: null,
      });
    }
  }
}
