import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

function parseSetCookies(setCookieHeaders: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) result[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return result;
}

async function startTestApp() {
  const config = loadConfig({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    ALLOW_IN_MEMORY: 'true',
    COOKIE_SECURE: 'false',
    XIANYU_QR_MODE: 'stub',
    XIANYU_PASSWORD_LOGIN_ENABLED: 'false',
    AUTO_REPLY_MODEL_ENABLED: 'false',
    AUTO_REPLY_SEND_MODE: 'simulate',
    PUBLIC_WEB_URL: 'https://fish.example.com',
  });
  const runtime = createApp(config);
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': `boot-${Date.now()}-${Math.random()}` },
    body: JSON.stringify({ email: 'mcp-owner@example.com', password: 'Password123!', displayName: 'MCP站长' }),
  });
  assert.equal(bootRes.status, 200);
  const bootBody = (await bootRes.json()) as { data: { profile: { id: string } } };
  const cookies = parseSetCookies(bootRes.headers.getSetCookie());
  const cookie = `session_id=${cookies.session_id}; csrf_token=${cookies.csrf_token}`;
  const csrf = cookies.csrf_token!;

  const acc1Res = await fetch(`${baseUrl}/api/v1/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf, 'idempotency-key': 'mcp-acc-1' },
    body: JSON.stringify({ platform: 'xianyu', sellerRef: 'mcp_seller_1', displayName: '授权店铺A' }),
  });
  const acc2Res = await fetch(`${baseUrl}/api/v1/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf, 'idempotency-key': 'mcp-acc-2' },
    body: JSON.stringify({ platform: 'xianyu', sellerRef: 'mcp_seller_2', displayName: '未授权店铺B' }),
  });
  const acc1 = ((await acc1Res.json()) as { data: { id: string } }).data;
  const acc2 = ((await acc2Res.json()) as { data: { id: string } }).data;

  return { runtime, baseUrl, adminId: bootBody.data.profile.id, cookie, csrf, acc1, acc2 };
}

function parseToolText(result: { content?: unknown }): Record<string, unknown> {
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0] as { text?: string } | undefined;
  assert.ok(first?.text, 'expected MCP tool text content');
  return JSON.parse(first.text) as Record<string, unknown>;
}

test('MCP HTTP endpoint enforces Bearer auth and stateless method guards', async () => {
  const { runtime, baseUrl } = await startTestApp();
  try {
    const noAuth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(noAuth.status, 401);
    assert.equal(((await noAuth.json()) as { error: { code: string } }).error.code, 'API_KEY_INVALID');

    const badMethod = await fetch(`${baseUrl}/mcp`, { method: 'GET' });
    assert.equal(badMethod.status, 405);
    assert.match(badMethod.headers.get('allow') ?? '', /POST/);
  } finally {
    await runtime.close();
  }
});

test('MCP Streamable HTTP client lists tools, enforces scopes/account isolation/confirmation gate, and consumes Hermes inbox', async () => {
  const { runtime, baseUrl, adminId, cookie, csrf, acc1, acc2 } = await startTestApp();
  try {
    // Create a Hermes API Key scoped to acc1 only, WITHOUT orders:read
    const keyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Hermes MCP Key',
        scopes: ['accounts:read', 'analytics:read', 'notifications:read', 'notifications:write', 'messages:write'],
        accountIds: [acc1.id],
      }),
    });
    assert.equal(keyRes.status, 201);
    const apiKeySecret = ((await keyRes.json()) as { data: { secret: string } }).data.secret;

    // Create hermes_inbox + wecom_app channels
    const inboxRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Hermes Weixin Gateway',
        kind: 'hermes_inbox',
        config: { label: 'Hermes' },
        eventTypes: ['market.deal_found'],
      }),
    });
    const inboxId = ((await inboxRes.json()) as { data: { channel: { id: string } } }).data.channel.id;

    await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: '微工作台',
        kind: 'wecom_app',
        config: { corpId: 'ww999', agentId: 1000003, toUser: '@all', msgType: 'news' },
        secret: 'never-leak-this-wecom-secret',
        eventTypes: ['market.deal_found'],
      }),
    });

    await runtime.notifications.publishEvent({
      adminId,
      eventType: 'market.deal_found',
      severity: 'high',
      dedupeKey: 'mcp:deal:1',
      title: '【捡漏】¥2999 Mac mini M4',
      bodyMarkdown: '低于 7 天中位价 25%',
      payload: { itemId: 'item_mcp_1', priceMinor: 299900 },
    });

    // Connect official MCP StreamableHTTPClientTransport with Bearer API Key
    const client = new Client({ name: 'hermes-test-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { Authorization: `Bearer ${apiKeySecret}` },
      },
    });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      const toolNames = listed.tools.map((t) => t.name);
      assert.ok(toolNames.includes('notifications_poll_inbox'));
      assert.ok(toolNames.includes('notifications_ack'));
      assert.ok(toolNames.includes('shop_list_accounts'));
      assert.ok(toolNames.includes('shop_send_message'));
      assert.ok(toolNames.length >= 16);

      // 1. Account list restricted strictly to acc1
      const accountsResult = await client.callTool({ name: 'shop_list_accounts', arguments: {} });
      assert.notEqual(accountsResult.isError, true);
      const accountsData = parseToolText(accountsResult) as { items: Array<{ id: string }>; total: number };
      assert.equal(accountsData.items.length, 1);
      assert.equal(accountsData.items[0]!.id, acc1.id);

      // 2. Dashboard succeeds for acc1, forbidden for acc2
      const dashOk = await client.callTool({ name: 'shop_get_dashboard', arguments: { accountId: acc1.id, range: '7d' } });
      assert.notEqual(dashOk.isError, true);
      const dashForbidden = await client.callTool({ name: 'shop_get_dashboard', arguments: { accountId: acc2.id, range: '7d' } });
      assert.equal(dashForbidden.isError, true);
      assert.equal((parseToolText(dashForbidden).error as { code: string }).code, 'FORBIDDEN');

      // 3. Missing scope (orders:read) rejected fail-closed
      const ordersDenied = await client.callTool({ name: 'shop_list_orders', arguments: {} });
      assert.equal(ordersDenied.isError, true);
      assert.equal((parseToolText(ordersDenied).error as { code: string }).code, 'API_KEY_SCOPE_FORBIDDEN');

      // 4. High-risk shop_send_message without confirmed=true rejected fail-closed
      const unconfirmedSend = await client.callTool({
        name: 'shop_send_message',
        arguments: { conversationId: '00000000-0000-4000-8000-000000000001', text: '在吗', confirmed: false },
      });
      assert.equal(unconfirmedSend.isError, true);
      assert.equal((parseToolText(unconfirmedSend).error as { code: string }).code, 'CONFIRMATION_REQUIRED');

      // 5. Notification channels response never exposes corpSecret
      const channelsResult = await client.callTool({ name: 'notifications_list_channels', arguments: {} });
      assert.notEqual(channelsResult.isError, true);
      assert.equal(JSON.stringify(channelsResult).includes('never-leak-this-wecom-secret'), false);

      // 6. Hermes inbox poll & ack round-trip
      const polled = await client.callTool({ name: 'notifications_poll_inbox', arguments: { channelId: inboxId, limit: 10 } });
      assert.notEqual(polled.isError, true);
      const polledItems = (parseToolText(polled).items as Array<{ id: string; title: string }>);
      assert.equal(polledItems.length, 1);
      assert.match(polledItems[0]!.title, /Mac mini M4/);

      const acked = await client.callTool({ name: 'notifications_ack', arguments: { deliveryIds: [polledItems[0]!.id] } });
      assert.notEqual(acked.isError, true);
      assert.equal(parseToolText(acked).acknowledged, 1);

      const polledAgain = await client.callTool({ name: 'notifications_poll_inbox', arguments: { channelId: inboxId, limit: 10 } });
      assert.equal((parseToolText(polledAgain).items as unknown[]).length, 0);
    } finally {
      await client.close();
    }
  } finally {
    await runtime.close();
  }
});

test('MCP stdio proxy connects to live HTTP API using FISHAGENT_API_URL + FISHAGENT_API_KEY', async () => {
  const { runtime, baseUrl, cookie, csrf, acc1 } = await startTestApp();
  try {
    const keyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Stdio Proxy Key',
        scopes: ['accounts:read', 'notifications:read'],
        accountIds: [acc1.id],
      }),
    });
    const apiKeySecret = ((await keyRes.json()) as { data: { secret: string } }).data.secret;

    const stdioScript = fileURLToPath(new URL('../dist/mcp-stdio.js', import.meta.url));
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [stdioScript],
      env: {
        ...process.env,
        FISHAGENT_API_URL: baseUrl,
        FISHAGENT_API_KEY: apiKeySecret,
      },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test-client', version: '1.0.0' });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      assert.ok(listed.tools.some((tool) => tool.name === 'shop_list_accounts'));

      const accResult = await client.callTool({ name: 'shop_list_accounts', arguments: {} });
      assert.notEqual(accResult.isError, true);
      const data = parseToolText(accResult) as { items: Array<{ id: string }> };
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0]!.id, acc1.id);

      // Missing scope rejected by remote HTTP gateway and propagated cleanly
      const denied = await client.callTool({ name: 'shop_list_orders', arguments: {} });
      assert.equal(denied.isError, true);
      assert.equal((parseToolText(denied).error as { code: string }).code, 'API_KEY_SCOPE_FORBIDDEN');
    } finally {
      await client.close();
    }
  } finally {
    await runtime.close();
  }
});
