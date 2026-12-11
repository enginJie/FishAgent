import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { CONVERSATION_BUYER_ROLE_IGNORED } from '../src/conversation-trade-role.js';
import { AccountProxyRuntime, encryptAccountProxyUrl, validateAndNormalizeProxyUrl } from '../src/market-proxy.js';
import type { ModelClient } from '../src/model-client.js';
import { ensureBuyerInquiryConversation, type MarketInquirePort } from '../src/xianyu-market-inquire.js';
import type { MarketSearchPort } from '../src/xianyu-market-search.js';

function parseSetCookies(setCookieHeaders: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) result[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return result;
}

function parseToolText(result: { content?: unknown }): Record<string, unknown> {
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0] as { text?: string } | undefined;
  assert.ok(first?.text, 'expected MCP tool text content');
  return JSON.parse(first.text) as Record<string, unknown>;
}

test('VS-4 Proxy: SSRF/metadata guard, credential masking, and real local HTTP proxy pass-through via undici ProxyAgent', async () => {
  // 1. Validation & SSRF rules
  assert.throws(() => validateAndNormalizeProxyUrl('socks5://1.2.3.4:1080'), /仅支持 http:\/\/ 或 https:\/\//);
  assert.throws(() => validateAndNormalizeProxyUrl('http://169.254.169.254:80', { allowPrivate: true }), /云元数据/);
  assert.throws(() => validateAndNormalizeProxyUrl('http://100.100.100.200:80', { allowPrivate: true }), /云元数据/);
  assert.throws(() => validateAndNormalizeProxyUrl('http://127.0.0.1:7890', { allowPrivate: false }), /默认禁止内网/);

  const valid = validateAndNormalizeProxyUrl('http://alice:TopSecret123@203.0.113.10:8080/ignored?x=1');
  assert.equal(valid.normalizedUrl, 'http://alice:TopSecret123@203.0.113.10:8080');
  assert.equal(valid.maskedUrl, 'http://***@203.0.113.10:8080');
  assert.equal(valid.maskedUrl.includes('TopSecret123'), false);
  assert.equal(valid.maskedUrl.includes('alice'), false);

  // 2. Real local target HTTP server + real local forward HTTP proxy server
  const targetHits: string[] = [];
  const targetServer = http.createServer((req, res) => {
    targetHits.push(req.url ?? '/');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ proxied: true, path: req.url }));
  });
  await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = (targetServer.address() as { port: number }).port;

  const proxyObservedAuth: string[] = [];
  const proxyServer = http.createServer((req, res) => {
    proxyObservedAuth.push(String(req.headers['proxy-authorization'] ?? ''));
    const forwardUrl = new URL(req.url!);
    const upstream = http.request(
      {
        hostname: forwardUrl.hostname,
        port: forwardUrl.port,
        path: `${forwardUrl.pathname}${forwardUrl.search}`,
        method: req.method,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
  const proxyPort = (proxyServer.address() as { port: number }).port;

  const encKey = 'test-proxy-encryption-key-vs4';
  const proxyCipher = encryptAccountProxyUrl(`http://proxyUser:SuperSecret99@127.0.0.1:${proxyPort}`, encKey);
  const proxyRuntime = new AccountProxyRuntime(
    async (accountId) => (accountId === 'acc-proxied' ? proxyCipher : undefined),
    encKey,
    { allowPrivate: true },
  );

  try {
    // Non-proxied account returns undefined (uses direct fetch)
    assert.equal(await proxyRuntime.resolveFetch('acc-direct'), undefined);

    // Proxied account routes through local HTTP proxy with Basic Proxy-Authorization
    const proxiedFetch = await proxyRuntime.resolveFetch('acc-proxied');
    assert.ok(proxiedFetch);
    const response = await proxiedFetch(`http://127.0.0.1:${targetPort}/mtop/probe?k=1`);
    assert.equal(response.status, 200);
    const json = (await response.json()) as { proxied: boolean; path: string };
    assert.equal(json.proxied, true);
    assert.equal(json.path, '/mtop/probe?k=1');
    assert.equal(targetHits.length, 1);
    assert.equal(
      proxyObservedAuth[0],
      `Basic ${Buffer.from('proxyUser:SuperSecret99').toString('base64')}`,
    );
  } finally {
    await proxyRuntime.close();
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => targetServer.close(() => resolve()));
  }
});

test('VS-4 E2E: L2 auto-inquire, forced trade_role=buyer blocking seller AutoReply, 24h seller cooldown, daily quota, MCP market_inquire_deal gate, account proxy API masking, and resale pricing bridge', async () => {
  const sentInquiries: Array<{ accountId: string; sellerRef: string; externalItemId: string; messageText: string; conversationId: string }> = [];

  const stubSearchPort: MarketSearchPort = {
    async searchItems() {
      return {
        success: true,
        hasMore: false,
        riskTriggered: false,
        items: [
          {
            externalItemId: '910001',
            title: 'MacBook Air M3 16+256 个人一手',
            priceMinor: 499900,
            imageUrls: ['https://img.alicdn.com/mba-1.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=910001',
            city: '上海',
            freeShipping: true,
            wantCount: 6,
            sellerRef: 'seller_alpha',
            sellerNickname: '浦东个人卖家A',
          },
          {
            externalItemId: '910002',
            title: 'MacBook Air M3 16+256 箱说全',
            priceMinor: 510000,
            imageUrls: ['https://img.alicdn.com/mba-2.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=910002',
            city: '杭州',
            freeShipping: true,
            wantCount: 4,
            sellerRef: 'seller_beta',
            sellerNickname: '西湖个人卖家B',
          },
          {
            externalItemId: '910003',
            title: 'MacBook Air M3 同卖家第二台',
            priceMinor: 505000,
            imageUrls: ['https://img.alicdn.com/mba-3.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=910003',
            city: '上海',
            freeShipping: true,
            wantCount: 2,
            sellerRef: 'seller_alpha',
            sellerNickname: '浦东个人卖家A',
          },
          {
            externalItemId: '910004',
            title: 'MacBook Air M3 常规行情价',
            priceMinor: 640000,
            imageUrls: [],
            itemUrl: 'https://www.goofish.com/item?id=910004',
            city: '北京',
            freeShipping: true,
            wantCount: 3,
            sellerRef: 'seller_gamma',
            sellerNickname: '常规卖家',
          },
        ],
      };
    },
    async fetchItemDetail({ externalItemId }) {
      const byId: Record<string, { title: string; priceMinor: number; sellerId: string; nickname: string }> = {
        '910001': { title: 'MacBook Air M3 16+256 个人一手', priceMinor: 499900, sellerId: 'seller_alpha', nickname: '浦东个人卖家A' },
        '910002': { title: 'MacBook Air M3 16+256 箱说全', priceMinor: 510000, sellerId: 'seller_beta', nickname: '西湖个人卖家B' },
        '910003': { title: 'MacBook Air M3 同卖家第二台', priceMinor: 505000, sellerId: 'seller_alpha', nickname: '浦东个人卖家A' },
      };
      const hit = byId[externalItemId];
      if (!hit) return { success: false, soldOrRemoved: true, riskTriggered: false };
      return {
        success: true,
        soldOrRemoved: false,
        riskTriggered: false,
        detail: {
          externalItemId,
          title: hit.title,
          description: '国行在保个人自用，无拆无修无暗病，顺丰包邮。',
          priceMinor: hit.priceMinor,
          imageUrls: [`https://img.alicdn.com/${externalItemId}.jpg`],
          wantCount: 5,
          browseCount: 120,
          seller: { sellerId: hit.sellerId, nickname: hit.nickname, city: '上海', soldCount: 6, itemCount: 2, goodRemarkCount: 6, badRemarkCount: 0 },
        },
      };
    },
  };

  const stubModelClient: ModelClient = {
    supportsWebSearch: false,
    supportsStructuredOutput: true,
    async complete() {
      return {
        model: 'stub-vision-vs4',
        content: JSON.stringify({
          isGenuineDeal: true,
          realPriceMinor: 500000,
          conditionGrade: '99新',
          isAccessoryOrBoxOnly: false,
          isDepositOrPlaceholder: false,
          hasDefectOrRepair: false,
          riskFlags: [],
          score: 90,
          summary: '个人自用无拆修，明显低于市场行情，值得跟进。',
        }),
      };
    },
  };

  let runtimeRef!: ReturnType<typeof createApp>;
  const inquirePort: MarketInquirePort = {
    async sendBuyerInquiry(input) {
      const extConvRef = `ext_conv_${input.sellerRef}_${input.externalItemId}`;
      const conversation = await ensureBuyerInquiryConversation(runtimeRef.store, {
        adminId: input.adminId,
        accountId: input.accountId,
        externalConversationRef: extConvRef,
        sellerRef: input.sellerRef,
        sellerNickname: input.sellerNickname,
        externalItemId: input.externalItemId,
        itemTitle: input.itemTitle,
        itemImageUrl: input.itemImageUrl,
      });
      await runtimeRef.messages.createMessage({
        adminId: input.adminId,
        conversationId: conversation.id,
        direction: 'outbound',
        senderRole: 'agent',
        bodyType: 'text',
        bodyText: input.messageText,
        externalMessageRef: `ext_msg_${Date.now()}_${Math.random()}`,
        source: 'human',
        requestId: input.requestId,
        traceId: input.traceId,
      });
      sentInquiries.push({
        accountId: input.accountId,
        sellerRef: input.sellerRef,
        externalItemId: input.externalItemId,
        messageText: input.messageText,
        conversationId: conversation.id,
      });
      return {
        conversationId: conversation.id,
        externalConversationRef: extConvRef,
        externalMessageRef: `ext_msg_ok_${input.externalItemId}`,
      };
    },
  };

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
    MARKET_PROXY_ALLOW_PRIVATE: 'false',
    PUBLIC_WEB_URL: 'https://fish.example.com',
  });
  const runtime = createApp(config, {
    marketSearchPort: stubSearchPort,
    marketInquirePort: inquirePort,
    marketModelClientResolver: async () => stubModelClient,
  });
  runtimeRef = runtime;
  await runtime.listen();
  const addr = runtime.server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Bootstrap & create account
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'vs4-boot' },
      body: JSON.stringify({ email: 'vs4@example.com', password: 'Password123!', displayName: 'VS4站长' }),
    });
    const bootBody = (await bootRes.json()) as { data: { profile: { id: string } } };
    const adminId = bootBody.data.profile.id;
    const cookies = parseSetCookies(bootRes.headers.getSetCookie());
    const cookie = `session_id=${cookies.session_id}; csrf_token=${cookies.csrf_token}`;
    const csrf = cookies.csrf_token!;

    const accRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf, 'idempotency-key': 'vs4-acc' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'my_own_seller_id', displayName: '主巡检号' }),
    });
    const accountId = ((await accRes.json()) as { data: { id: string } }).data.id;

    // 2. Enable scan + configure encrypted account proxy (verify password never echoed & private rejected)
    const badProxyRes = await fetch(`${baseUrl}/api/v1/accounts/${accountId}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ proxyUrl: 'http://127.0.0.1:7890' }),
    });
    assert.equal(badProxyRes.status, 422);

    const policyRes = await fetch(`${baseUrl}/api/v1/accounts/${accountId}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ allowMarketScan: true, proxyUrl: 'http://myuser:NeverRevealPass@203.0.113.55:8888' }),
    });
    assert.equal(policyRes.status, 200);
    const policyText = await policyRes.text();
    assert.equal(policyText.includes('NeverRevealPass'), false);
    assert.equal(policyText.includes('myuser'), false);
    const policyData = (JSON.parse(policyText) as { data: { policy: { hasProxy: boolean; proxyMasked?: string } } }).data.policy;
    assert.equal(policyData.hasProxy, true);
    assert.equal(policyData.proxyMasked, 'http://***@203.0.113.55:8888');

    // Clear proxy cleanly
    const clearProxyRes = await fetch(`${baseUrl}/api/v1/accounts/${accountId}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ proxyUrl: null }),
    });
    assert.equal(clearProxyRes.status, 200);
    assert.equal(((await clearProxyRes.json()) as { data: { policy: { hasProxy: boolean } } }).data.policy.hasProxy, false);

    // 3. Create L2 auto-inquire rule with inquireMaxPerDay = 1
    const ruleRes = await fetch(`${baseUrl}/api/v1/market/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        monitorAccountId: accountId,
        name: 'MacBook Air M3 L2 监控',
        ruleType: 'keyword_search',
        queryKeyword: 'MacBook Air M3',
        minPriceMinor: 300000,
        maxPriceMinor: 530000,
        pollIntervalSeconds: 420,
        aiFilterEnabled: true,
        actionMode: 'notify_and_inquire',
        inquireMaxPerDay: 1,
        inquireTemplate: '你好，{{title}}（{{price}}）还在吗？无拆修我直接拍',
      }),
    });
    assert.equal(ruleRes.status, 201);
    const ruleId = ((await ruleRes.json()) as { data: { rule: { id: string } } }).data.rule.id;

    // 4. Execute scan: 3 deals match (<5300), all 3 notified, ONLY 1st auto-inquired due to inquireMaxPerDay=1
    const runRes = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/run-now`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: '{}',
    });
    assert.equal(runRes.status, 200);
    const runSummary = ((await runRes.json()) as { data: { summary: { dealsCreated: number; notifiedCount: number; inquiredCount: number } } }).data.summary;
    assert.equal(runSummary.dealsCreated, 3);
    assert.equal(runSummary.notifiedCount, 3);
    assert.equal(runSummary.inquiredCount, 1);
    assert.equal(sentInquiries.length, 1);
    assert.equal(sentInquiries[0]!.sellerRef, 'seller_alpha');
    assert.match(sentInquiries[0]!.messageText, /¥4999/);

    // 5. CRITICAL REGRESSION: Seller replies on the inquired conversation MUST NEVER trigger seller AutoReply!
    const alphaConvId = sentInquiries[0]!.conversationId;
    const alphaConv = await runtime.store.getConversation(adminId, alphaConvId);
    assert.equal(alphaConv?.tradeRole, 'buyer');
    assert.equal(alphaConv?.tradeRoleSource, 'market_inquire');
    assert.equal(alphaConv?.tradeRoleItemRef, '910001');

    // Inbound reply #1 (same item)
    const sellerReply1 = await runtime.messages.createMessage({
      adminId,
      conversationId: alphaConvId,
      direction: 'inbound',
      senderRole: 'buyer',
      bodyType: 'text',
      bodyText: '在的，今天能拍吗？',
      externalMessageRef: 'seller_reply_1',
      source: 'im_push',
      requestId: 'req-reply-1',
      traceId: 'trc-reply-1',
    });
    const autoRun1 = await runtime.autoReply.processInbound({
      adminId,
      conversationId: alphaConvId,
      inboundMessageId: sellerReply1.message.messageId,
      requestId: 'req-ar-1',
      traceId: 'trc-ar-1',
    });
    assert.equal(autoRun1.run.decision, 'skipped');
    assert.equal(autoRun1.run.failureCode, CONVERSATION_BUYER_ROLE_IGNORED);

    // Inbound reply #2 (itemless follow-up message from seller_alpha)
    const sellerReply2 = await runtime.messages.createMessage({
      adminId,
      conversationId: alphaConvId,
      direction: 'inbound',
      senderRole: 'buyer',
      bodyType: 'text',
      bodyText: '顺丰包邮直接发',
      externalMessageRef: 'seller_reply_2',
      source: 'im_push',
      requestId: 'req-reply-2',
      traceId: 'trc-reply-2',
    });
    const autoRun2 = await runtime.autoReply.processInbound({
      adminId,
      conversationId: alphaConvId,
      inboundMessageId: sellerReply2.message.messageId,
      requestId: 'req-ar-2',
      traceId: 'trc-ar-2',
    });
    assert.equal(autoRun2.run.decision, 'skipped');
    assert.equal(autoRun2.run.failureCode, CONVERSATION_BUYER_ROLE_IGNORED);

    // Confirm zero AI outbound replies were sent on that conversation
    const convMessages = await runtime.store.listMessages(adminId, alphaConvId, { limit: 20 });
    assert.equal(convMessages.items.filter((m) => m.source === 'ai').length, 0);

    // 6. Verify 24h seller cooldown & duplicate deal guard via REST API
    const dealsList = ((await (await fetch(`${baseUrl}/api/v1/market/deals?ruleId=${ruleId}`, { headers: { cookie } })).json()) as {
      data: { items: Array<{ id: string; actionStatus: string; item?: { externalItemId: string } }> };
    }).data.items;
    const dealAlpha1 = dealsList.find((d) => d.item?.externalItemId === '910001')!;
    const dealBeta = dealsList.find((d) => d.item?.externalItemId === '910002')!;
    const dealAlpha2 = dealsList.find((d) => d.item?.externalItemId === '910003')!;

    assert.equal(dealAlpha1.actionStatus, 'inquired');
    assert.equal(dealBeta.actionStatus, 'notified');

    // Duplicate inquire on dealAlpha1 -> 409 MARKET_DEAL_ALREADY_INQUIRED
    const dupRes = await fetch(`${baseUrl}/api/v1/market/deals/${dealAlpha1.id}/inquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ accountId }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(((await dupRes.json()) as { error: { code: string } }).error.code, 'MARKET_DEAL_ALREADY_INQUIRED');

    // Different item (910003) from SAME seller_alpha within 24h -> 409 MARKET_INQUIRE_SELLER_COOLDOWN
    const cooldownRes = await fetch(`${baseUrl}/api/v1/market/deals/${dealAlpha2.id}/inquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ accountId, message: '第二台还在吗？' }),
    });
    assert.equal(cooldownRes.status, 409);
    assert.equal(((await cooldownRes.json()) as { error: { code: string } }).error.code, 'MARKET_INQUIRE_SELLER_COOLDOWN');

    // 7. MCP market_inquire_deal: scope guard (market:engage) + confirmed=true gate + success on seller_beta
    const readOnlyKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ name: 'No Engage Key', scopes: ['market:read', 'market:write'], accountIds: [accountId] }),
    });
    const readOnlySecret = ((await readOnlyKeyRes.json()) as { data: { secret: string } }).data.secret;

    const engageKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ name: 'Hermes Engage Key', scopes: ['market:read', 'market:engage'], accountIds: [accountId] }),
    });
    const engageSecret = ((await engageKeyRes.json()) as { data: { secret: string } }).data.secret;

    // 7a. Key without market:engage must be rejected
    const noEngageClient = new Client({ name: 'no-engage-client', version: '1.0.0' });
    await noEngageClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${readOnlySecret}` } },
    }));
    try {
      const denied = await noEngageClient.callTool({
        name: 'market_inquire_deal',
        arguments: { dealId: dealBeta.id, accountId, message: '在吗？', confirmed: true },
      });
      assert.equal(denied.isError, true);
      assert.equal((parseToolText(denied).error as { code: string }).code, 'API_KEY_SCOPE_FORBIDDEN');
    } finally {
      await noEngageClient.close();
    }

    // 7b. Key with market:engage must require confirmed=true, then succeed on seller_beta
    const engageClient = new Client({ name: 'hermes-engage-client', version: '1.0.0' });
    await engageClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${engageSecret}` } },
    }));
    try {
      const unconfirmed = await engageClient.callTool({
        name: 'market_inquire_deal',
        arguments: { dealId: dealBeta.id, accountId, message: '在吗？箱说全的话我直接拍', confirmed: false },
      });
      assert.equal(unconfirmed.isError, true);
      assert.equal((parseToolText(unconfirmed).error as { code: string }).code, 'CONFIRMATION_REQUIRED');

      const okRes = await engageClient.callTool({
        name: 'market_inquire_deal',
        arguments: { dealId: dealBeta.id, accountId, message: '在吗？箱说全的话我直接拍', confirmed: true },
      });
      assert.notEqual(okRes.isError, true);
      const okData = parseToolText(okRes) as { deal: { actionStatus: string }; inquireLog: { triggerSource: string; status: string }; conversationId: string };
      assert.equal(okData.deal.actionStatus, 'inquired');
      assert.equal(okData.inquireLog.triggerSource, 'mcp_hermes');
      assert.equal(okData.inquireLog.status, 'sent');
      const betaConv = await runtime.store.getConversation(adminId, okData.conversationId);
      assert.equal(betaConv?.tradeRole, 'buyer');
      assert.equal(betaConv?.tradeRoleSource, 'market_inquire');
    } finally {
      await engageClient.close();
    }

    // Verify GET /api/v1/market/inquiries lists both inquiries (auto_l2 + mcp_hermes)
    const inqListRes = await fetch(`${baseUrl}/api/v1/market/inquiries`, { headers: { cookie } });
    assert.equal(inqListRes.status, 200);
    const inqItems = ((await inqListRes.json()) as { data: { items: Array<{ triggerSource: string; status: string }> } }).data.items;
    assert.equal(inqItems.length, 2);
    assert.ok(inqItems.some((item) => item.triggerSource === 'auto_l2'));
    assert.ok(inqItems.some((item) => item.triggerSource === 'mcp_hermes'));

    // 8. Pricing-feedback product draft conversion with custom resale price
    const draftRes = await fetch(`${baseUrl}/api/v1/market/deals/${dealBeta.id}/convert-to-product-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ targetAccountId: accountId, priceMinor: 589900 }),
    });
    assert.equal(draftRes.status, 201);
    const draftBody = ((await draftRes.json()) as {
      data: {
        product: { priceMinor: number; knowledgeBase?: string };
        pricingReference: { suggestedPriceMinor: number; benchmark7d?: { sampleCount: number } };
      };
    }).data;
    assert.equal(draftBody.product.priceMinor, 589900);
    assert.match(draftBody.product.knowledgeBase ?? '', /建议转售定价：¥5899\.00/);
    assert.match(draftBody.product.knowledgeBase ?? '', /预计毛差 \+¥799\.00/);
    assert.ok((draftBody.pricingReference.benchmark7d?.sampleCount ?? 0) >= 3);
  } finally {
    await runtime.close();
  }
});
