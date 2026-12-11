import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { resolveRouteAuthPolicy } from '../src/api-key-route-policy.js';
import { isWithinQuietHours } from '../src/notification-service.js';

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

test('resolveRouteAuthPolicy enforces fail-closed session_only on sensitive routes', () => {
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/auth/api-keys'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/auth/invites'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/accounts/password-login'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/settings/openai'), { mode: 'session_only' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/accounts'), { mode: 'scope', scope: 'accounts:read' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/notifications/inbox/poll'), { mode: 'scope', scope: 'notifications:read' });
  assert.deepEqual(resolveRouteAuthPolicy('POST', '/api/v1/notifications/inbox/ack'), { mode: 'scope', scope: 'notifications:write' });
  assert.deepEqual(resolveRouteAuthPolicy('GET', '/api/v1/unknown/path'), { mode: 'session_only' });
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
