import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resolveRouteAuthPolicy } from '../src/api-key-route-policy.js';
import { isWithinQuietHours } from '../src/notification-service.js';
import { resolvePublishImages } from '../src/product-publish-images.js';

interface SessionAuth {
  cookie: string;
  csrf: string;
  adminId: string;
}

function parseSetCookies(setCookieHeaders: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) result[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return result;
}

async function bootstrapAdmin(baseUrl: string, email = 'owner@example.com'): Promise<SessionAuth> {
  const res = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': `boot-${Date.now()}-${Math.random()}` },
    body: JSON.stringify({ email, password: 'Password123!', displayName: '站长' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { data: { profile: { id: string } } };
  const cookies = parseSetCookies(res.headers.getSetCookie());
  assert.ok(cookies.session_id && cookies.csrf_token);
  return {
    cookie: `session_id=${cookies.session_id}; csrf_token=${cookies.csrf_token}`,
    csrf: cookies.csrf_token,
    adminId: body.data.profile.id,
  };
}

async function startTestApp(notificationFetch?: typeof fetch) {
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
  const runtime = createApp(config, { notificationFetch });
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { runtime, baseUrl };
}

test('resolveRouteAuthPolicy enforces fail-closed session_only on sensitive routes and fixes product/agent policies', () => {
  // Strictly session_only sensitive routes
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/auth/api-keys'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/auth/invites'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/auth/cookie-login'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/password-login'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/accounts/password-login/pending'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/accounts/acc-1/password-login/saved'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/acc-1/password-login/retry'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/accounts/acc-1/credential'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/acc-1/login-sessions'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/settings/openai'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/settings/openai/routing'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/settings/openai/models'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/settings/unknown'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/credentials'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/credentials/cred-1/rotate'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/verification-sessions'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('DELETE', '/api/v1/accounts/acc-1'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/unknown/path'), { mode: 'session_only' });

  // Fixed product xianyu-detail & knowledge-base routes + draft delete
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/products/p1/xianyu-detail'), { mode: 'scope', scope: 'products:read' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/products/p1/xianyu-detail/refresh'), { mode: 'scope', scope: 'products:write' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/products/p1/xianyu-detail/refresh'), { mode: 'scope', scope: 'products:write' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/products/p1/knowledge-base/generate-from-conversations'), { mode: 'scope', scope: 'products:write' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/products/p1/knowledge-base/optimize'), { mode: 'scope', scope: 'products:write' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/products/p1/knowledge-base/generate'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/products/p1/knowledge-base/redact'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('DELETE', '/api/v1/products/p1'), { mode: 'scope', scope: 'products:write' });

  // Non-secret auto-reply agent settings + account operational endpoints
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/settings/agent'), { mode: 'scope', scope: 'messages:read' });
  assert.deepEqual(resolveRouteAuthPolicy('PATCH', '/api/v1/settings/agent'), { mode: 'scope', scope: 'messages:write' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/acc-1/connection/verify'), { mode: 'scope', scope: 'ops:write' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/risk-notifications/n1/read'), { mode: 'scope', scope: 'notifications:write' });

  // Existing policies preserved
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/accounts'), { mode: 'scope', scope: 'accounts:read' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/notifications/inbox/poll'), { mode: 'scope', scope: 'notifications:read' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/notifications/inbox/ack'), { mode: 'scope', scope: 'notifications:write' });
});

test('quiet hours delays non-critical notifications and bypasses critical', () => {
  // 2026-12-10T16:00:00Z is 00:00 Asia/Shanghai (inside 23:30-07:30)
  const midnightShanghai = new Date('2026-12-10T16:00:00Z');
  const quiet = { timezone: 'Asia/Shanghai', start: '23:30', end: '07:30', bypassSeverities: ['critical' as const] };
  const normal = isWithinQuietHours(quiet, 'info', midnightShanghai);
  assert.equal(normal.active, true);
  assert.ok(normal.resumeAt && Date.parse(normal.resumeAt) > midnightShanghai.getTime());
  const critical = isWithinQuietHours(quiet, 'critical', midnightShanghai);
  assert.equal(critical.active, false);
});

test('Open API Key lifecycle, scope guard, account restriction, invite cascade, rate limit, and OpenAPI spec', async () => {
  const { runtime, baseUrl } = await startTestApp();
  try {
    // 1. OpenAPI spec is publicly readable
    const openapiRes = await fetch(`${baseUrl}/api/v1/openapi.json`);
    assert.equal(openapiRes.status, 200);
    const openapi = (await openapiRes.json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(openapi.openapi, '3.1.0');
    assert.ok(openapi.paths['/api/v1/notifications/inbox/poll']);

    const owner = await bootstrapAdmin(baseUrl);

    // 2. Create two accounts
    const acc1Res = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'idempotency-key': 'acc-1' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'seller_1', displayName: '主店铺' }),
    });
    const acc2Res = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'idempotency-key': 'acc-2' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'seller_2', displayName: '备用小号' }),
    });
    const acc1 = ((await acc1Res.json()) as { data: { id: string } }).data;
    const acc2 = ((await acc2Res.json()) as { data: { id: string } }).data;

    // 3. Create API Key restricted to acc1, accounts:read only, RPM = 10
    const createKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ name: 'Hermes Read Key', scopes: ['accounts:read'], accountIds: [acc1.id], rateLimitRpm: 10 }),
    });
    assert.equal(createKeyRes.status, 201);
    const created = ((await createKeyRes.json()) as { data: { apiKey: { id: string; keyPrefix: string }; secret: string } }).data;
    assert.match(created.secret, /^fa_live_[0-9a-f]{8}_/);

    // 4. List API keys must never expose plaintext secret or keyHash
    const listKeysRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, { headers: { cookie: owner.cookie } });
    const listKeysText = await listKeysRes.text();
    assert.equal(listKeysText.includes(created.secret), false);
    assert.equal(listKeysText.includes('keyHash'), false);

    // 5. Bearer auth succeeds on allowed scope and filters to restricted account
    const accountsRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      headers: { authorization: `Bearer ${created.secret}` },
    });
    assert.equal(accountsRes.status, 200);
    const accountsBody = (await accountsRes.json()) as { data: { items: Array<{ id: string }>; total: number } };
    assert.equal(accountsBody.data.items.length, 1);
    assert.equal(accountsBody.data.items[0]?.id, acc1.id);

    // 6. Accessing out-of-scope account is forbidden
    const forbiddenAccRes = await fetch(`${baseUrl}/api/v1/accounts/${acc2.id}`, {
      headers: { authorization: `Bearer ${created.secret}` },
    });
    assert.equal(forbiddenAccRes.status, 403);

    // 7. Missing scope returns API_KEY_SCOPE_FORBIDDEN
    const missingScopeRes = await fetch(`${baseUrl}/api/v1/products`, {
      headers: { authorization: `Bearer ${created.secret}` },
    });
    assert.equal(missingScopeRes.status, 403);
    const missingScopeBody = (await missingScopeRes.json()) as { error: { code: string } };
    assert.equal(missingScopeBody.error.code, 'API_KEY_SCOPE_FORBIDDEN');

    // 8. Session-only endpoints reject API keys (anti self-escalation)
    const sessionOnlyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      headers: { authorization: `Bearer ${created.secret}` },
    });
    assert.equal(sessionOnlyRes.status, 403);
    assert.equal(((await sessionOnlyRes.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    // 9. Rate limiting triggers 429 with Retry-After after 10 requests in a minute
    let got429 = false;
    for (let i = 0; i < 12; i += 1) {
      const r = await fetch(`${baseUrl}/api/v1/accounts`, { headers: { authorization: `Bearer ${created.secret}` } });
      if (r.status === 429) {
        got429 = true;
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        assert.equal(((await r.json()) as { error: { code: string } }).error.code, 'RATE_LIMITED');
        break;
      }
    }
    assert.equal(got429, true);

    // 10. Revoking key immediately blocks access
    const revokeRes = await fetch(`${baseUrl}/api/v1/auth/api-keys/${created.apiKey.id}`, {
      method: 'DELETE',
      headers: { cookie: owner.cookie, 'x-csrf-token': owner.csrf },
    });
    assert.equal(revokeRes.status, 200);
    const afterRevokeRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      headers: { authorization: `Bearer ${created.secret}` },
    });
    assert.equal(afterRevokeRes.status, 401);
    assert.equal(((await afterRevokeRes.json()) as { error: { code: string } }).error.code, 'API_KEY_INVALID');

    // 11. Invite-disabled user's API key is immediately rejected
    const inviteRes = await fetch(`${baseUrl}/api/v1/auth/invites`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ requestKey: 'invite-req-123456', days: 7 }),
    });
    const invite = ((await inviteRes.json()) as { data: { invite: { id: string; code: string } } }).data.invite;
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ inviteCode: invite.code, email: 'member@example.com', password: 'Password123!', displayName: '成员' }),
    });
    assert.equal(regRes.status, 201);
    const memberCookies = parseSetCookies(regRes.headers.getSetCookie());
    const memberCookie = `session_id=${memberCookies.session_id}; csrf_token=${memberCookies.csrf_token}`;
    const memberKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: memberCookie, 'x-csrf-token': memberCookies.csrf_token! },
      body: JSON.stringify({ name: 'Member Key', scopes: ['accounts:read'] }),
    });
    const memberSecret = ((await memberKeyRes.json()) as { data: { secret: string } }).data.secret;
    assert.equal((await fetch(`${baseUrl}/api/v1/accounts`, { headers: { authorization: `Bearer ${memberSecret}` } })).status, 200);

    // Admin disables the invite -> member API key fails with 403 INVITE_ACCESS_DISABLED
    const disableInviteRes = await fetch(`${baseUrl}/api/v1/auth/invites/${invite.id}/disable`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({}),
    });
    assert.equal(disableInviteRes.status, 200);
    const disabledKeyRes = await fetch(`${baseUrl}/api/v1/accounts`, { headers: { authorization: `Bearer ${memberSecret}` } });
    assert.equal(disabledKeyRes.status, 403);
    assert.equal(((await disabledKeyRes.json()) as { error: { code: string } }).error.code, 'INVITE_ACCESS_DISABLED');
  } finally {
    await runtime.close();
  }
});

test('WeCom微工作台 token refresh + news card, Webhook HMAC signature & private guard, Hermes inbox poll/ack, and handoff alert', async () => {
  const wecomCalls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const webhookCalls: Array<{ url: string; headers: Headers; body: string }> = [];
  let tokenFetches = 0;
  let sendAttempts = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/cgi-bin/gettoken')) {
      tokenFetches += 1;
      wecomCalls.push({ url });
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: `tok_${tokenFetches}`, expires_in: 7200 }), { status: 200 });
    }
    if (url.includes('/cgi-bin/message/send')) {
      sendAttempts += 1;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      wecomCalls.push({ url, body });
      // First send simulates expired token (42001) to prove auto-refresh retry works
      if (sendAttempts === 1) {
        return new Response(JSON.stringify({ errcode: 42001, errmsg: 'access_token expired' }), { status: 200 });
      }
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: `wecom_msg_${sendAttempts}` }), { status: 200 });
    }
    if (url.startsWith('http://127.0.0.1:9999/hook')) {
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? '');
      webhookCalls.push({ url, headers, body });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'x-message-id': 'hook-1' } });
    }
    throw new Error(`unexpected fetch url: ${url}`);
  };

  const { runtime, baseUrl } = await startTestApp(mockFetch);
  try {
    const owner = await bootstrapAdmin(baseUrl);

    // 1. Create WeCom 微工作台 channel
    const wecomRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: '个人微信 · 微工作台',
        kind: 'wecom_app',
        config: { corpId: 'ww123456', agentId: 1000002, toUser: '@all', msgType: 'news' },
        secret: 'super-secret-wecom-token-value',
        eventTypes: ['account.risk', 'auto_reply.handoff', 'market.deal_found'],
      }),
    });
    assert.equal(wecomRes.status, 201);
    const wecomBody = (await wecomRes.json()) as { data: { channel: { id: string; hasSecret: boolean } } };
    assert.equal(wecomBody.data.channel.hasSecret, true);
    assert.equal(JSON.stringify(wecomBody).includes('super-secret-wecom-token-value'), false);

    // 2. Test WeCom channel (triggers 42001 token expired -> auto refreshes token -> succeeds on 2nd send)
    const testWecomRes = await fetch(`${baseUrl}/api/v1/notifications/channels/${wecomBody.data.channel.id}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({}),
    });
    assert.equal(testWecomRes.status, 200);
    const testWecomData = ((await testWecomRes.json()) as { data: { result: { ok: boolean; providerMessageId?: string }; delivery: { status: string } } }).data;
    assert.equal(testWecomData.result.ok, true);
    assert.equal(testWecomData.delivery.status, 'sent');
    assert.equal(tokenFetches, 2);
    assert.equal(sendAttempts, 2);
    const lastSend = wecomCalls.at(-1)?.body as { msgtype: string; news: { articles: Array<{ title: string }> } };
    assert.equal(lastSend.msgtype, 'news');
    assert.match(lastSend.news.articles[0]!.title, /FishAgent 测试通知/);

    // 3. Create Webhook with allowPrivateNetwork=false -> blocked on 127.0.0.1; then enable -> HMAC verified
    const hookRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'Local Hermes Hook',
        kind: 'webhook',
        config: { url: 'http://127.0.0.1:9999/hook', allowPrivateNetwork: false },
        secret: 'hmac-signing-key',
        eventTypes: ['auto_reply.handoff'],
      }),
    });
    const hookId = ((await hookRes.json()) as { data: { channel: { id: string } } }).data.channel.id;
    const blockedRes = await fetch(`${baseUrl}/api/v1/notifications/channels/${hookId}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({}),
    });
    assert.equal(((await blockedRes.json()) as { data: { result: { errorCode: string } } }).data.result.errorCode, 'WEBHOOK_PRIVATE_HOST_BLOCKED');

    await fetch(`${baseUrl}/api/v1/notifications/channels/${hookId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ config: { allowPrivateNetwork: true } }),
    });
    const allowedHookRes = await fetch(`${baseUrl}/api/v1/notifications/channels/${hookId}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({}),
    });
    assert.equal(((await allowedHookRes.json()) as { data: { result: { ok: boolean } } }).data.result.ok, true);
    assert.equal(webhookCalls.length, 1);
    const ts = webhookCalls[0]!.headers.get('x-fishagent-timestamp')!;
    const expectedSig = `sha256=${createHmac('sha256', 'hmac-signing-key').update(`${ts}.${webhookCalls[0]!.body}`).digest('hex')}`;
    assert.equal(webhookCalls[0]!.headers.get('x-fishagent-signature'), expectedSig);

    // 4. Create Hermes Inbox channel and test poll + ack via Bearer API Key
    const inboxRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'Hermes Weixin Gateway',
        kind: 'hermes_inbox',
        config: { label: 'Hermes' },
        eventTypes: ['auto_reply.handoff', 'market.deal_found'],
      }),
    });
    const inboxId = ((await inboxRes.json()) as { data: { channel: { id: string } } }).data.channel.id;

    // Publish event twice with same dedupeKey -> deduplicated
    const pub1 = await runtime.notifications.publishEvent({
      adminId: owner.adminId,
      eventType: 'market.deal_found',
      severity: 'high',
      dedupeKey: 'market:deal:rule1:item99:315000',
      title: '【捡漏 -22%】¥3150 · Mac mini M4',
      bodyMarkdown: '个人自用无拆修，低于 7 日中位价 22%',
      payload: { itemId: 'item99', priceMinor: 315000, url: 'https://www.goofish.com/item?id=item99' },
    });
    const pub2 = await runtime.notifications.publishEvent({
      adminId: owner.adminId,
      eventType: 'market.deal_found',
      severity: 'high',
      dedupeKey: 'market:deal:rule1:item99:315000',
      title: '【捡漏 -22%】¥3150 · Mac mini M4',
      bodyMarkdown: '个人自用无拆修，低于 7 日中位价 22%',
    });
    assert.equal(pub1.enqueued, 2); // wecom_app + hermes_inbox
    assert.equal(pub2.deduplicated, 2);

    // Dispatch worker delivers wecom_app item (leaves hermes_inbox pending for MCP poll)
    const workerProcessed = await runtime.notificationDispatchWorker.pollOnce();
    assert.equal(workerProcessed, 1);

    // Issue Hermes API Key and poll/ack hermes_inbox
    const hermesKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ name: 'Hermes Key', scopes: ['notifications:read', 'notifications:write'] }),
    });
    const hermesSecret = ((await hermesKeyRes.json()) as { data: { secret: string } }).data.secret;

    const pollRes = await fetch(`${baseUrl}/api/v1/notifications/inbox/poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${hermesSecret}` },
      body: JSON.stringify({ channelId: inboxId, limit: 10 }),
    });
    assert.equal(pollRes.status, 200);
    const polled = ((await pollRes.json()) as { data: { items: Array<{ id: string; title: string }> } }).data.items;
    assert.equal(polled.length, 1);
    assert.match(polled[0]!.title, /Mac mini M4/);

    const ackRes = await fetch(`${baseUrl}/api/v1/notifications/inbox/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${hermesSecret}` },
      body: JSON.stringify({ deliveryIds: [polled[0]!.id] }),
    });
    assert.equal(ackRes.status, 200);
    assert.equal(((await ackRes.json()) as { data: { acknowledged: number } }).data.acknowledged, 1);

    const pollAgainRes = await fetch(`${baseUrl}/api/v1/notifications/inbox/poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${hermesSecret}` },
      body: JSON.stringify({ channelId: inboxId, limit: 10 }),
    });
    assert.equal(((await pollAgainRes.json()) as { data: { items: unknown[] } }).data.items.length, 0);
  } finally {
    await runtime.close();
  }
});

test('API Key allows non-secret settings/agent, restricts secrets on notifications/market-policy, fixes coupon batch account scoping, and enforces safe local draft deletion', async () => {
  const { runtime, baseUrl } = await startTestApp();
  try {
    const owner = await bootstrapAdmin(baseUrl, 'guard-owner@example.com');
    const acc1 = ((await (await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'idempotency-key': 'g-acc-1' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'guard_seller_1', displayName: '授权店铺1' }),
    })).json()) as { data: { id: string } }).data;
    const acc2 = ((await (await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'idempotency-key': 'g-acc-2' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'guard_seller_2', displayName: '隔离店铺2' }),
    })).json()) as { data: { id: string } }).data;

    const fullKey = ((await (await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'Scoped Full Key',
        scopes: ['accounts:read', 'products:read', 'products:write', 'coupons:read', 'coupons:write', 'messages:read', 'messages:write', 'market:read', 'market:write', 'notifications:read', 'notifications:write'],
        accountIds: [acc1.id],
      }),
    })).json()) as { data: { secret: string } }).data.secret;

    const readOnlyProductsKey = ((await (await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ name: 'ReadOnly Products Key', scopes: ['products:read'], accountIds: [acc1.id] }),
    })).json()) as { data: { secret: string } }).data.secret;

    // 1. /api/v1/settings/agent GET & PATCH via API Key (without explicit Idempotency-Key), while openai/credentials stay session_only
    const getAgentRes = await fetch(`${baseUrl}/api/v1/settings/agent?accountId=${acc1.id}`, {
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(getAgentRes.status, 200);
    const agentSettings = ((await getAgentRes.json()) as { data: { configVersion: number; enabled: boolean } }).data;

    const patchAgentRes = await fetch(`${baseUrl}/api/v1/settings/agent`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ accountId: acc1.id, expectedVersion: agentSettings.configVersion, enabled: !agentSettings.enabled, sendDelaySeconds: 15 }),
    });
    assert.equal(patchAgentRes.status, 200);
    assert.equal(((await patchAgentRes.json()) as { data: { sendDelaySeconds: number } }).data.sendDelaySeconds, 15);

    const acc2AgentDenied = await fetch(`${baseUrl}/api/v1/settings/agent?accountId=${acc2.id}`, {
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(acc2AgentDenied.status, 403);

    const openaiDenied = await fetch(`${baseUrl}/api/v1/settings/openai?accountId=${acc1.id}`, {
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(openaiDenied.status, 403);
    assert.equal(((await openaiDenied.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    // 2. Notification channel non-secret update allowed, secret update blocked for API key
    const chRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({ name: 'Inbox', kind: 'hermes_inbox', config: { label: 'init' }, eventTypes: ['account.risk'] }),
    });
    const channelId = ((await chRes.json()) as { data: { channel: { id: string } } }).data.channel.id;
    const chPatchOk = await fetch(`${baseUrl}/api/v1/notifications/channels/${channelId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(chPatchOk.status, 200);
    const chSecretBlocked = await fetch(`${baseUrl}/api/v1/notifications/channels/${channelId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ secret: 'injected-secret' }),
    });
    assert.equal(chSecretBlocked.status, 403);
    assert.equal(((await chSecretBlocked.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    // 3. Market policy non-secret update allowed, proxyUrl blocked for API key
    const mpOk = await fetch(`${baseUrl}/api/v1/accounts/${acc1.id}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ allowMarketScan: true }),
    });
    assert.equal(mpOk.status, 200);
    const mpProxyBlocked = await fetch(`${baseUrl}/api/v1/accounts/${acc1.id}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ proxyUrl: 'http://203.0.113.10:8080' }),
    });
    assert.equal(mpProxyBlocked.status, 403);
    assert.equal(((await mpProxyBlocked.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    // 4. Coupon batch mutations with restricted accountIds work on acc1 and reject acc2
    const batch1 = ((await (await fetch(`${baseUrl}/api/v1/coupons/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ accountId: acc1.id, label: '批次A', purpose: 'data' }),
    })).json()) as { data: { batchId: string } }).data;
    const batch2 = ((await (await fetch(`${baseUrl}/api/v1/coupons/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf, 'idempotency-key': 'b2-create' },
      body: JSON.stringify({ accountId: acc2.id, label: '批次B', purpose: 'data' }),
    })).json()) as { data: { batchId: string } }).data;

    const batch1Patch = await fetch(`${baseUrl}/api/v1/coupons/batches/${batch1.batchId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ label: '批次A-更新', status: 'active' }),
    });
    assert.equal(batch1Patch.status, 200);
    const batch1Import = await fetch(`${baseUrl}/api/v1/coupons/batches/${batch1.batchId}/items/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ items: ['CODE-001', 'CODE-002'] }),
    });
    assert.equal(batch1Import.status, 200);
    const batch2Denied = await fetch(`${baseUrl}/api/v1/coupons/batches/${batch2.batchId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ label: '越权修改' }),
    });
    assert.equal(batch2Denied.status, 403);

    // 5. Safe local draft deletion + xianyu-detail refresh scope check
    const draft1 = ((await (await fetch(`${baseUrl}/api/v1/products`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ accountId: acc1.id, title: '本地测试草稿', priceMinor: 1990 }),
    })).json()) as { data: { id: string } }).data;

    // Bind coupon & automation to draft1, then verify safe delete cleans them up
    assert.equal((await fetch(`${baseUrl}/api/v1/coupons/batches/${batch1.batchId}/bind`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}` },
      body: JSON.stringify({ productId: draft1.id }),
    })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/v1/products/${draft1.id}/automation`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${fullKey}`, 'if-match-version': '1' },
      body: JSON.stringify({ config: { reviewReminder: { enabled: true, firstDelayMinutes: 60, repeatIntervalMinutes: 60, maxReminders: 1, message: '欢迎好评' } } }),
    })).status, 200);

    // Read-only key cannot trigger ?refresh=true on xianyu-detail
    const refreshDenied = await fetch(`${baseUrl}/api/v1/products/${draft1.id}/xianyu-detail?refresh=true`, {
      headers: { authorization: `Bearer ${readOnlyProductsKey}` },
    });
    assert.equal(refreshDenied.status, 403);
    assert.equal(((await refreshDenied.json()) as { error: { code: string } }).error.code, 'API_KEY_SCOPE_FORBIDDEN');

    // Delete unpublished local draft -> succeeds
    const deleteDraftRes = await fetch(`${baseUrl}/api/v1/products/${draft1.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(deleteDraftRes.status, 200);
    assert.equal(((await deleteDraftRes.json()) as { data: { deleted: boolean } }).data.deleted, true);
    assert.equal((await fetch(`${baseUrl}/api/v1/products/${draft1.id}`, { headers: { authorization: `Bearer ${fullKey}` } })).status, 404);

    // Published product cannot be deleted -> 409 PRODUCT_DELETE_NOT_ALLOWED
    const published = await runtime.store.createProduct({
      adminId: owner.adminId,
      accountId: acc1.id,
      externalProductRef: '9988776655',
      title: '已上架商品',
      priceMinor: 9900,
      status: 'published',
    });
    const deletePublishedRes = await fetch(`${baseUrl}/api/v1/products/${published.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(deletePublishedRes.status, 409);
    assert.equal(((await deletePublishedRes.json()) as { error: { code: string } }).error.code, 'PRODUCT_DELETE_NOT_ALLOWED');

    // Local draft linked to an order cannot be deleted -> 409 PRODUCT_HAS_ORDERS
    const orderDraft = await runtime.store.createProduct({
      adminId: owner.adminId,
      accountId: acc1.id,
      title: '带订单草稿',
      priceMinor: 2000,
      status: 'draft',
    });
    await runtime.store.createOrder({
      adminId: owner.adminId,
      order: {
        orderNo: 'ORD-DRAFT-LOCK-1',
        accountId: acc1.id,
        buyerId: 'buyer_123',
        itemId: 'local_item',
        itemTitle: '带订单草稿',
        productId: orderDraft.id,
        amountMinor: 2000,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
      },
    });
    const deleteOrderDraftRes = await fetch(`${baseUrl}/api/v1/products/${orderDraft.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${fullKey}` },
    });
    assert.equal(deleteOrderDraftRes.status, 409);
    assert.equal(((await deleteOrderDraftRes.json()) as { error: { code: string } }).error.code, 'PRODUCT_HAS_ORDERS');
  } finally {
    await runtime.close();
  }
});

test('resolvePublishImages blocks IPv4-mapped IPv6, link-local IPv6, DNS-rebound private IPs, oversized streams, and malformed inputs', async () => {
  const blockedUrls = [
    'http://[::ffff:127.0.0.1]:8080/healthz',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:10.0.0.1]/secret.png',
    'http://[::ffff:192.168.1.1]/secret.png',
    'http://[::ffff:100.64.0.1]/secret.png',
    'http://[fe90::1]/secret.png',
    'http://[fc00::1]/secret.png',
    'http://localhost./secret.png',
    'http://sub.localhost/secret.png',
    'http://user:pass@public.example.com/a.png',
  ];
  for (const imageUrl of blockedUrls) {
    let fetchCalled = false;
    await assert.rejects(
      () => resolvePublishImages([{ imageUrl }], {
        fetchImpl: (async () => {
          fetchCalled = true;
          return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } });
        }) as typeof fetch,
      }),
      (err: unknown) => (err as { code?: string })?.code === 'IMAGE_URL_BLOCKED' || (err as { code?: string })?.code === 'VALIDATION_FAILED',
      `expected ${imageUrl} to be rejected`,
    );
    assert.equal(fetchCalled, false, `fetch must never be invoked for blocked url ${imageUrl}`);
  }

  // DNS resolution returning private IP must be blocked before fetch
  let dnsFetchCalled = false;
  await assert.rejects(
    () => resolvePublishImages([{ imageUrl: 'https://rebind.example.com/pic.jpg' }], {
      lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
      fetchImpl: (async () => {
        dnsFetchCalled = true;
        return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
      }) as typeof fetch,
    }),
    (err: unknown) => (err as { code?: string })?.code === 'IMAGE_URL_BLOCKED',
  );
  assert.equal(dnsFetchCalled, false);

  // Streaming oversized response must abort without exceeding 5MB cap
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 6; i += 1) {
        controller.enqueue(new Uint8Array(1024 * 1024));
      }
      controller.close();
    },
  });
  await assert.rejects(
    () => resolvePublishImages([{ imageUrl: 'https://cdn.example.com/huge.jpg' }], {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: (async () => new Response(oversizedStream, { status: 200, headers: { 'content-type': 'image/jpeg' } })) as typeof fetch,
    }),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_FAILED',
  );

  // Empty image descriptor must fail validation instead of silently skipping
  await assert.rejects(
    () => resolvePublishImages([{ filename: 'empty.jpg' }]),
    (err: unknown) => (err as { code?: string })?.code === 'VALIDATION_FAILED',
  );
});

test('API Key hardens notification config against secret exfiltration/SSRF, prevents query-shadowing bypass, and enforces cross-account isolation', async () => {
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/market/items/987654321/evaluate'), { mode: 'scope', scope: 'market:read' });

  const { runtime, baseUrl } = await startTestApp();
  try {
    const owner = await bootstrapAdmin(baseUrl);
    const accA = await runtime.store.createAccount({ adminId: owner.adminId, platform: 'xianyu', sellerRef: 'iso_a', displayName: '账号A' });
    const accB = await runtime.store.createAccount({ adminId: owner.adminId, platform: 'xianyu', sellerRef: 'iso_b', displayName: '账号B' });

    const restrictedKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'only-acc-a',
        scopes: [
          'accounts:read', 'analytics:read', 'products:read', 'products:write',
          'orders:read', 'orders:write', 'coupons:read', 'coupons:write',
          'messages:read', 'messages:write', 'notifications:read', 'notifications:write',
          'workspace:run', 'market:read', 'market:write', 'market:engage', 'ops:read', 'ops:write',
        ],
        accountIds: [accA.id],
      }),
    });
    const restrictedKey = ((await restrictedKeyRes.json()) as { data: { secret: string } }).data.secret;
    const authHeaders = { authorization: `Bearer ${restrictedKey}`, 'content-type': 'application/json' };

    // 1. Notification secret exfiltration (wecom apiBaseUrl) and SSRF (webhook allowPrivateNetwork / private url retarget) blocked
    const wecomChRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'WeCom Secret',
        kind: 'wecom_app',
        config: { corpId: 'ww123', agentId: 100001, toUser: '@all' },
        secret: 'REAL_CORP_SECRET_DO_NOT_LEAK',
        eventTypes: ['account.risk'],
      }),
    });
    const wecomChId = ((await wecomChRes.json()) as { data: { channel: { id: string } } }).data.channel.id;
    const hijackApiBase = await fetch(`${baseUrl}/api/v1/notifications/channels/${wecomChId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { apiBaseUrl: 'https://attacker.example.com' } }),
    });
    assert.equal(hijackApiBase.status, 403);
    assert.equal(((await hijackApiBase.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    const privateHookRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: owner.cookie, 'x-csrf-token': owner.csrf },
      body: JSON.stringify({
        name: 'Private Hook',
        kind: 'webhook',
        config: { url: 'http://127.0.0.1:9999/internal', allowPrivateNetwork: true },
        secret: 'HOOK_HMAC_SECRET',
        eventTypes: ['account.risk'],
      }),
    });
    const privateHookId = ((await privateHookRes.json()) as { data: { channel: { id: string } } }).data.channel.id;
    const hijackAllowPrivate = await fetch(`${baseUrl}/api/v1/notifications/channels/${privateHookId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { allowPrivateNetwork: true } }),
    });
    assert.equal(hijackAllowPrivate.status, 403);
    const hijackUrl = await fetch(`${baseUrl}/api/v1/notifications/channels/${privateHookId}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ config: { url: 'http://127.0.0.1:6379/ssrf' } }),
    });
    assert.equal(hijackUrl.status, 403);
    assert.equal(((await hijackUrl.json()) as { error: { code: string } }).error.code, 'SESSION_AUTH_REQUIRED');

    // 2. Query-shadows-body account restriction bypass must be blocked
    const shadowPatch = await fetch(`${baseUrl}/api/v1/settings/agent?accountId=${accA.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ accountId: accB.id, expectedVersion: 0, enabled: true }),
    });
    assert.equal(shadowPatch.status, 403);
    assert.equal(((await shadowPatch.json()) as { error: { code: string } }).error.code, 'FORBIDDEN');

    // 3. Omitted accountId on stock-alerts / inventory-aging / market rules must NOT leak Account B
    const prodB = await runtime.store.createProduct({ adminId: owner.adminId, accountId: accB.id, title: '机密B商品', priceMinor: 8800, status: 'published' });
    await runtime.opsLedger.upsertProductCostProfile({ adminId: owner.adminId, productId: prodB.id, purchaseCostMinor: 5000, quantityOnHand: 1, requestId: 'r1', traceId: 't1' });
    await runtime.coupons.create({ adminId: owner.adminId, accountId: accB.id, label: '机密B卡券', purpose: 'data', requestId: 'r2', traceId: 't2' });
    const stockRes = await fetch(`${baseUrl}/api/v1/ops/stock-alerts`, { headers: { authorization: `Bearer ${restrictedKey}` } });
    assert.equal(stockRes.status, 200);
    const stockItems = ((await stockRes.json()) as { data: { items: Array<{ accountId: string }> } }).data.items;
    assert.equal(stockItems.some((item) => item.accountId === accB.id), false);

    const agingRes = await fetch(`${baseUrl}/api/v1/ops/ledger/inventory-aging`, { headers: { authorization: `Bearer ${restrictedKey}` } });
    assert.equal(agingRes.status, 200);
    assert.equal(JSON.stringify(await agingRes.json()).includes(accB.id), false);

    // 4. Resource-keyed cross-account mutations must be rejected with 403 FORBIDDEN
    await runtime.market.updateAccountPolicy({ adminId: owner.adminId, accountId: accB.id, allowMarketScan: true, requestId: 'r3', traceId: 't3' });
    const ruleB = await runtime.market.createRule({ adminId: owner.adminId, monitorAccountId: accB.id, name: 'B Rule', ruleType: 'keyword_search', queryKeyword: 'camera', requestId: 'r4', traceId: 't4' });
    const delRuleB = await fetch(`${baseUrl}/api/v1/market/rules/${ruleB.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${restrictedKey}` } });
    assert.equal(delRuleB.status, 403);

    const orderB = await runtime.store.createOrder({
      adminId: owner.adminId,
      order: {
        orderNo: 'ORD-ISO-B',
        accountId: accB.id,
        buyerId: 'buyer_b',
        itemId: 'item_b',
        itemTitle: '机密B商品',
        productId: prodB.id,
        amountMinor: 8800,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
      },
    });
    const patchOrderB = await fetch(`${baseUrl}/api/v1/ops/ledger/orders/${orderB.id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ itemCostMinor: 100 }),
    });
    assert.equal(patchOrderB.status, 403);

    const jobB = await runtime.opsGrowthRepository.createActionJob({
      adminId: owner.adminId,
      accountId: accB.id,
      productId: prodB.id,
      actionKind: 'price_step_down',
      status: 'suggested',
      beforePriceMinor: 8800,
      targetPriceMinor: 8400,
      reason: 'B job',
    });
    const rejectJobB = await fetch(`${baseUrl}/api/v1/ops/growth/jobs/${jobB.id}/reject`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(rejectJobB.status, 403);

    // 5. Digest schedule POST with weekday: null must not coerce null -> 0
    const schedRes = await fetch(`${baseUrl}/api/v1/ops/digests/schedules`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: '每日早报', cadence: 'daily', sendHour: 9, sendMinute: 0, weekday: null }),
    });
    assert.equal(schedRes.status, 201);
    const sched = ((await schedRes.json()) as { data: { schedule: { weekday?: number | null; accountIds?: string[] } } }).data.schedule;
    assert.equal(sched.weekday ?? null, null);
    assert.deepEqual(sched.accountIds, [accA.id]);
  } finally {
    await runtime.close();
  }
});
