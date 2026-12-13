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
  try {
    return JSON.parse(first.text) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`expected JSON tool text, got: ${first.text}`, { cause: error });
  }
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

test('MCP Streamable HTTP & stdio cover all 8 domains (103 tools) with confirmation gates, SSRF guard, and account isolation', async () => {
  const { runtime, baseUrl, adminId, cookie, csrf, acc1, acc2 } = await startTestApp();
  try {
    // Full-scope key restricted strictly to acc1
    const keyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Full 8-Domain MCP Key',
        scopes: [
          'accounts:read', 'products:read', 'products:write', 'orders:read', 'orders:write',
          'coupons:read', 'coupons:write', 'messages:read', 'messages:write', 'analytics:read',
          'market:read', 'market:write', 'market:engage', 'notifications:read', 'notifications:write',
          'ops:read', 'ops:write', 'workspace:run',
        ],
        accountIds: [acc1.id],
      }),
    });
    assert.equal(keyRes.status, 201);
    const apiKeySecret = ((await keyRes.json()) as { data: { secret: string } }).data.secret;

    // Seed a notification channel, a local order, a market rule/deal, and a growth suggestion job
    const wecomRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'MCP 测试渠道',
        kind: 'wecom_app',
        config: { corpId: 'ww888', agentId: 1000010, toUser: '@all', msgType: 'news' },
        secret: 'keep-this-channel-secret-private',
        eventTypes: ['account.risk', 'ops.daily_digest'],
      }),
    });
    const channelId = ((await wecomRes.json()) as { data: { channel: { id: string } } }).data.channel.id;

    await runtime.store.createOrder({
      adminId,
      order: {
        orderNo: 'MCP-ORD-1001',
        accountId: acc1.id,
        buyerId: 'buyer_mcp_1',
        itemId: 'item_mcp_1001',
        itemTitle: '测试卡密商品',
        amountMinor: 3990,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
      },
    });

    const publishedProd = await runtime.store.createProduct({
      adminId,
      accountId: acc1.id,
      externalProductRef: 'xy_pub_999',
      title: '线上滞销在售商品',
      priceMinor: 20000,
      status: 'published',
    });

    // Enable market scan for acc1 and seed a deal event for convert-to-draft
    await runtime.market.updateAccountPolicy({ adminId, accountId: acc1.id, allowMarketScan: true, requestId: 'seed-mp', traceId: 'seed-mp' });
    const rule = await runtime.market.createRule({
      adminId,
      monitorAccountId: acc1.id,
      name: 'Mac mini 盯盘',
      ruleType: 'keyword_search',
      queryKeyword: 'Mac mini M4',
      requestId: 'seed-rule',
      traceId: 'seed-rule',
    });
    const observed = await (runtime.market as unknown as {
      repository: import('../src/market-repository.js').MarketRepository;
    }).repository.upsertObservedItem({
      adminId,
      externalItemId: '9876543210',
      title: '国行 Mac mini M4 16+256 几乎全新',
      description: '自用闲置带箱说',
      imageUrls: ['https://img.alicdn.com/demo.jpg'],
      itemUrl: 'https://www.goofish.com/item?id=9876543210',
      currentPriceMinor: 310000,
      status: 'active',
      ruleId: rule.id,
      observedAt: new Date().toISOString(),
    });
    const { deal } = await (runtime.market as unknown as {
      repository: import('../src/market-repository.js').MarketRepository;
    }).repository.createDealEvent({
      adminId,
      ruleId: rule.id,
      marketItemId: observed.item.id,
      eventKind: 'new_low_price',
      priceMinor: 310000,
      benchmarkMedianMinor: 360000,
      discountPct: 13.9,
      aiStatus: 'passed',
      aiScore: 88,
      aiSummary: '个人自用无拆修',
      aiRiskFlags: [],
    });

    // Seed a suggested listing action job for ops_reject_listing_action
    const growthJob = await runtime.opsGrowthRepository.createActionJob({
      adminId,
      accountId: acc1.id,
      productId: publishedProd.id,
      actionKind: 'price_step_down',
      status: 'suggested',
      beforePriceMinor: 20000,
      targetPriceMinor: 19400,
      reason: '测试阶梯降价建议',
    });

    const client = new Client({ name: 'full-domain-http-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiKeySecret}` } },
    });
    await client.connect(transport);

    try {
      const listed = await client.listTools();
      assert.equal(listed.tools.length, 103, `expected 103 MCP tools, got ${listed.tools.length}`);

      // Confirmation gate spot-checks across all 8 domains
      const gateCases: Array<{ name: string; args: Record<string, unknown> }> = [
        { name: 'shop_create_product_draft', args: { accountId: acc1.id, title: '未确认草稿', confirmed: false } },
        { name: 'shop_delete_product_draft', args: { productId: publishedProd.id, confirmed: false } },
        { name: 'shop_downshelf_product', args: { productId: publishedProd.id, confirmed: false } },
        { name: 'shop_edit_remote_product', args: { productId: publishedProd.id, priceYuan: 99, confirmed: false } },
        { name: 'shop_reshelf_product', args: { productId: publishedProd.id, confirmed: false } },
        { name: 'shop_delete_remote_product', args: { productId: publishedProd.id, confirmed: false } },
        { name: 'shop_sync_products', args: { accountId: acc1.id, confirmed: false } },
        { name: 'shop_publish_product', args: { accountId: acc1.id, title: 'x', description: 'y', priceYuan: 10, postageMode: 'free', images: [{ dataBase64: 'AQID' }], confirmed: false } },
        { name: 'shop_create_coupon_batch', args: { accountId: acc1.id, purpose: 'data', label: '测试', confirmed: false } },
        { name: 'shop_deliver_order', args: { accountId: acc1.id, orderNo: 'MCP-ORD-1001', confirmed: false } },
        { name: 'shop_refresh_orders', args: { accountId: acc1.id, confirmed: false } },
        { name: 'shop_update_auto_reply_settings', args: { accountId: acc1.id, expectedVersion: 0, enabled: false, confirmed: false } },
        { name: 'shop_verify_account_connection', args: { accountId: acc1.id, confirmed: false } },
        { name: 'market_convert_deal_to_draft', args: { dealId: deal.id, targetAccountId: acc1.id, confirmed: false } },
        { name: 'ops_upsert_digest_schedule', args: { name: '晚报', confirmed: false } },
        { name: 'ops_update_growth_policy', args: { accountId: acc1.id, allowPolish: false, confirmed: false } },
        { name: 'ops_reject_listing_action', args: { jobId: growthJob.id, confirmed: false } },
        { name: 'notifications_update_channel', args: { channelId, enabled: false, confirmed: false } },
      ];
      for (const tc of gateCases) {
        const res = await client.callTool({ name: tc.name, arguments: tc.args });
        assert.equal(res.isError, true, `${tc.name} must fail when confirmed=false`);
        assert.equal((parseToolText(res).error as { code: string }).code, 'CONFIRMATION_REQUIRED', `${tc.name} expected CONFIRMATION_REQUIRED`);
      }

      // 1. Products full local lifecycle + cost + automation + SSRF publish guard
      const createdDraft = parseToolText(await client.callTool({
        name: 'shop_create_product_draft',
        arguments: { accountId: acc1.id, title: 'MCP 本地草稿', description: '原描述', priceYuan: 88.5, knowledgeBase: '包邮发顺丰', confirmed: true },
      })) as { id: string; priceMinor: number; configVersion: number };
      assert.equal(createdDraft.priceMinor, 8850);

      const gotProduct = parseToolText(await client.callTool({
        name: 'shop_get_product',
        arguments: { productId: createdDraft.id },
      })) as { title: string; configVersion: number };
      assert.equal(gotProduct.title, 'MCP 本地草稿');

      const updatedProduct = parseToolText(await client.callTool({
        name: 'shop_update_product',
        arguments: { productId: createdDraft.id, expectedVersion: gotProduct.configVersion, title: 'MCP 已更新草稿', priceYuan: 79.9, confirmed: true },
      })) as { title: string; priceMinor: number; configVersion: number };
      assert.equal(updatedProduct.title, 'MCP 已更新草稿');
      assert.equal(updatedProduct.priceMinor, 7990);
      assert.equal(updatedProduct.configVersion, 2);

      const setCost = parseToolText(await client.callTool({
        name: 'ops_set_product_cost',
        arguments: { productId: createdDraft.id, purchaseCostYuan: 50, refurbishCostYuan: 5, quantityOnHand: 2, confirmed: true },
      })) as { profile: { purchaseCostMinor: number; refurbishCostMinor: number } };
      assert.equal(setCost.profile.purchaseCostMinor, 5000);
      assert.equal(setCost.profile.refurbishCostMinor, 500);

      const gotCost = parseToolText(await client.callTool({
        name: 'ops_get_product_cost',
        arguments: { productId: createdDraft.id },
      })) as { profile: { purchaseCostMinor: number } };
      assert.equal(gotCost.profile.purchaseCostMinor, 5000);

      const autoGet = parseToolText(await client.callTool({
        name: 'shop_get_product_automation',
        arguments: { productId: createdDraft.id },
      })) as { configVersion: number };
      const autoUpd = parseToolText(await client.callTool({
        name: 'shop_update_product_automation',
        arguments: {
          productId: createdDraft.id,
          expectedVersion: autoGet.configVersion,
          config: { unpaidAutoReprice: { enabled: true, mode: 'fixed', targetPriceYuan: 75 } },
          confirmed: true,
        },
      })) as { config: { unpaidAutoReprice: { enabled: boolean; targetPriceMinor: number } }; configVersion: number };
      assert.equal(autoUpd.config.unpaidAutoReprice.enabled, true);
      assert.equal(autoUpd.config.unpaidAutoReprice.targetPriceMinor, 7500);

      const batchAuto = parseToolText(await client.callTool({
        name: 'shop_batch_update_product_automation',
        arguments: {
          productIds: [createdDraft.id],
          expectedConfigVersions: { [createdDraft.id]: autoUpd.configVersion },
          config: { reviewReminder: { enabled: true, firstDelayMinutes: 120, repeatIntervalMinutes: 120, maxReminders: 1, message: '请给好评' } },
          confirmed: true,
        },
      })) as { updatedProductIds: string[] };
      assert.deepEqual(batchAuto.updatedProductIds, [createdDraft.id]);

      // SSRF blocked on publish preview with private IP imageUrl
      const ssrfPreview = await client.callTool({
        name: 'shop_preview_product_publish',
        arguments: {
          accountId: acc1.id,
          title: 'SSRF Test',
          description: 'desc',
          images: [{ imageUrl: 'http://127.0.0.1:8080/secret.png' }],
          confirmed: true,
        },
      });
      assert.equal(ssrfPreview.isError, true);
      assert.equal((parseToolText(ssrfPreview).error as { code: string }).code, 'IMAGE_URL_BLOCKED');

      // Published product cannot be deleted via MCP
      const deletePubErr = await client.callTool({
        name: 'shop_delete_product_draft',
        arguments: { productId: publishedProd.id, confirmed: true },
      });
      assert.equal(deletePubErr.isError, true);
      assert.equal((parseToolText(deletePubErr).error as { code: string }).code, 'PRODUCT_DELETE_NOT_ALLOWED');

      // 2. Coupons full lifecycle + cost + stock alert
      const batch = parseToolText(await client.callTool({
        name: 'shop_create_coupon_batch',
        arguments: { accountId: acc1.id, label: 'MCP 虚拟卡密', purpose: 'data', confirmed: true },
      })) as { batchId: string };
      const batchDetail = parseToolText(await client.callTool({
        name: 'shop_get_coupon_batch',
        arguments: { batchId: batch.batchId },
      })) as { label: string };
      assert.equal(batchDetail.label, 'MCP 虚拟卡密');

      const imported = parseToolText(await client.callTool({
        name: 'shop_import_coupon_items',
        arguments: { batchId: batch.batchId, items: ['KEY-AAA-1', 'KEY-BBB-2'], confirmed: true },
      })) as { importedCount: number };
      assert.equal(imported.importedCount, 2);

      const bound = parseToolText(await client.callTool({
        name: 'shop_bind_coupon_product',
        arguments: { batchId: batch.batchId, productId: createdDraft.id, confirmed: true },
      })) as { binding: { productId: string } };
      assert.equal(bound.binding.productId, createdDraft.id);

      const unbound = parseToolText(await client.callTool({
        name: 'shop_unbind_coupon_product',
        arguments: { batchId: batch.batchId, productId: createdDraft.id, confirmed: true },
      })) as { unbound: boolean };
      assert.equal(unbound.unbound, true);

      const batchCost = parseToolText(await client.callTool({
        name: 'ops_set_coupon_batch_cost',
        arguments: { batchId: batch.batchId, unitCostYuan: 3.5, supplierNote: '通道1', confirmed: true },
      })) as { cost: { unitCostMinor: number } };
      assert.equal(batchCost.cost.unitCostMinor, 350);
      assert.equal((parseToolText(await client.callTool({ name: 'ops_get_coupon_batch_cost', arguments: { batchId: batch.batchId } })) as { cost: { unitCostMinor: number } }).cost.unitCostMinor, 350);

      const stockRule = parseToolText(await client.callTool({
        name: 'ops_set_coupon_stock_alert',
        arguments: { batchId: batch.batchId, enabled: true, lowStockThreshold: 8, lowDaysThreshold: 3, cooldownHours: 12, confirmed: true },
      })) as { rule: { lowStockThreshold: number } };
      assert.equal(stockRule.rule.lowStockThreshold, 8);
      assert.equal((parseToolText(await client.callTool({ name: 'ops_get_coupon_stock_alert', arguments: { batchId: batch.batchId } })) as { rule: { lowStockThreshold: number } }).rule.lowStockThreshold, 8);

      const updatedBatch = parseToolText(await client.callTool({
        name: 'shop_update_coupon_batch',
        arguments: { batchId: batch.batchId, label: 'MCP 虚拟卡密-已启', status: 'active', confirmed: true },
      })) as { status: string };
      assert.equal(updatedBatch.status, 'active');

      const voided = parseToolText(await client.callTool({
        name: 'shop_void_coupon_batch',
        arguments: { batchId: batch.batchId, confirmed: true },
      })) as { voided: boolean };
      assert.equal(voided.voided, true);

      // Delete the local draft cleanly now
      const deletedDraft = parseToolText(await client.callTool({
        name: 'shop_delete_product_draft',
        arguments: { productId: createdDraft.id, confirmed: true },
      })) as { deleted: boolean };
      assert.equal(deletedDraft.deleted, true);

      // 3. Orders detail + delivery preview
      const gotOrder = parseToolText(await client.callTool({
        name: 'shop_get_order',
        arguments: { orderNo: 'MCP-ORD-1001', accountId: acc1.id },
      })) as { orderNo: string; amountMinor: number };
      assert.equal(gotOrder.orderNo, 'MCP-ORD-1001');
      assert.equal(gotOrder.amountMinor, 3990);

      const previewDeliv = parseToolText(await client.callTool({
        name: 'shop_preview_order_delivery',
        arguments: { accountId: acc1.id, orderNo: 'MCP-ORD-1001', deliveryType: 'manual', trackingRef: 'SF123456' },
      })) as { state: string };
      assert.equal(previewDeliv.state, 'ready');

      // 4. Conversations & Auto-reply settings
      const arGet = parseToolText(await client.callTool({
        name: 'shop_get_auto_reply_settings',
        arguments: { accountId: acc1.id },
      })) as { configVersion: number };
      const arUpd = parseToolText(await client.callTool({
        name: 'shop_update_auto_reply_settings',
        arguments: { accountId: acc1.id, expectedVersion: arGet.configVersion, enabled: false, sendDelaySeconds: 20, confirmed: true },
      })) as { enabled: boolean; sendDelaySeconds: number };
      assert.equal(arUpd.enabled, false);
      assert.equal(arUpd.sendDelaySeconds, 20);

      // Out-of-scope account blocked
      const acc2Blocked = await client.callTool({ name: 'shop_get_account', arguments: { accountId: acc2.id } });
      assert.equal(acc2Blocked.isError, true);
      assert.equal((parseToolText(acc2Blocked).error as { code: string }).code, 'FORBIDDEN');

      // 5. Accounts detail + market policy
      const gotAcc = parseToolText(await client.callTool({
        name: 'shop_get_account',
        arguments: { accountId: acc1.id },
      })) as { account: { id: string }; connection: { status: string } };
      assert.equal(gotAcc.account.id, acc1.id);
      assert.ok(['online', 'offline', 'connecting', 'expired', 'unknown'].includes(gotAcc.connection.status));

      const mpUpd = parseToolText(await client.callTool({
        name: 'shop_update_account_market_policy',
        arguments: { accountId: acc1.id, allowMarketScan: false, clearCooldown: true, confirmed: true },
      })) as { policy: { allowMarketScan: boolean } };
      assert.equal(mpUpd.policy.allowMarketScan, false);
      assert.equal((parseToolText(await client.callTool({ name: 'shop_get_account_market_policy', arguments: { accountId: acc1.id } })) as { policy: { allowMarketScan: boolean } }).policy.allowMarketScan, false);

      // 6. Market convert-to-draft + inquiries
      const converted = parseToolText(await client.callTool({
        name: 'market_convert_deal_to_draft',
        arguments: { dealId: deal.id, targetAccountId: acc1.id, priceYuan: 3550, confirmed: true },
      })) as { product: { id: string; priceMinor: number } };
      assert.equal(converted.product.priceMinor, 355000);
      const autoCost = parseToolText(await client.callTool({
        name: 'ops_get_product_cost',
        arguments: { productId: converted.product.id },
      })) as { profile: { purchaseCostMinor: number } };
      assert.equal(autoCost.profile.purchaseCostMinor, 310000);
      const inquiries = parseToolText(await client.callTool({
        name: 'market_list_inquiries',
        arguments: { limit: 10 },
      })) as { items: unknown[] };
      assert.ok(Array.isArray(inquiries.items));

      // 7. Ops center: digest schedules CRUD, runs, ledger settings/recompute, growth policy/jobs/reject
      const sched = parseToolText(await client.callTool({
        name: 'ops_upsert_digest_schedule',
        arguments: { name: '每日晚报', cadence: 'daily', sendHour: 21, sendMinute: 0, accountIds: [acc1.id], confirmed: true },
      })) as { schedule: { id: string; name: string } };
      assert.equal(sched.schedule.name, '每日晚报');
      assert.equal((parseToolText(await client.callTool({ name: 'ops_list_digest_schedules', arguments: {} })) as { items: unknown[] }).items.length, 1);
      const schedUpdated = parseToolText(await client.callTool({
        name: 'ops_upsert_digest_schedule',
        arguments: { scheduleId: sched.schedule.id, name: '每日晚报V2', enabled: false, confirmed: true },
      })) as { schedule: { name: string; enabled: boolean } };
      assert.equal(schedUpdated.schedule.name, '每日晚报V2');
      assert.equal(schedUpdated.schedule.enabled, false);
      assert.ok(Array.isArray((parseToolText(await client.callTool({ name: 'ops_list_digest_runs', arguments: { limit: 5 } })) as { items: unknown[] }).items));
      assert.equal((parseToolText(await client.callTool({ name: 'ops_delete_digest_schedule', arguments: { scheduleId: sched.schedule.id, confirmed: true } })) as { deleted: boolean }).deleted, true);

      const ledgerSettings = parseToolText(await client.callTool({
        name: 'ops_update_ledger_settings',
        arguments: { platformFeeBps: 80, defaultPhysicalShippingYuan: 15, confirmed: true },
      })) as { settings: { platformFeeBps: number; defaultPhysicalShippingMinor: number } };
      assert.equal(ledgerSettings.settings.platformFeeBps, 80);
      assert.equal(ledgerSettings.settings.defaultPhysicalShippingMinor, 1500);
      assert.equal((parseToolText(await client.callTool({ name: 'ops_get_ledger_settings', arguments: {} })) as { settings: { platformFeeBps: number } }).settings.platformFeeBps, 80);
      const recomputed = parseToolText(await client.callTool({
        name: 'ops_recompute_ledger',
        arguments: { accountId: acc1.id, confirmed: true },
      })) as { processed: number };
      assert.equal(recomputed.processed, 1);

      const growthPol = parseToolText(await client.callTool({
        name: 'ops_update_growth_policy',
        arguments: { accountId: acc1.id, allowPolish: false, executionMode: 'dry_run', maxPolishPerDay: 6, confirmed: true },
      })) as { policy: { executionMode: string; maxPolishPerDay: number } };
      assert.equal(growthPol.policy.executionMode, 'dry_run');
      assert.equal(growthPol.policy.maxPolishPerDay, 6);
      assert.equal((parseToolText(await client.callTool({ name: 'ops_get_growth_policy', arguments: { accountId: acc1.id } })) as { policy: { maxPolishPerDay: number } }).policy.maxPolishPerDay, 6);
      assert.equal((parseToolText(await client.callTool({ name: 'ops_list_growth_jobs', arguments: { accountId: acc1.id } })) as { items: unknown[] }).items.length, 1);
      const rejectedJob = parseToolText(await client.callTool({
        name: 'ops_reject_listing_action',
        arguments: { jobId: growthJob.id, confirmed: true },
      })) as { job: { status: string } };
      assert.equal(rejectedJob.job.status, 'rejected');

      // Re-rejecting already-rejected job must fail with CONFLICT
      const reReject = await client.callTool({
        name: 'ops_reject_listing_action',
        arguments: { jobId: growthJob.id, confirmed: true },
      });
      assert.equal(reReject.isError, true);
      assert.equal((parseToolText(reReject).error as { code: string }).code, 'CONFLICT');

      // ops_list_stale_listings with enqueueSuggestions=true requires confirmed=true
      const staleEnqueueNoConfirm = await client.callTool({
        name: 'ops_list_stale_listings',
        arguments: { accountId: acc1.id, enqueueSuggestions: true },
      });
      assert.equal(staleEnqueueNoConfirm.isError, true);
      assert.equal((parseToolText(staleEnqueueNoConfirm).error as { code: string }).code, 'CONFIRMATION_REQUIRED');

      const staleEnqueueConfirmed = await client.callTool({
        name: 'ops_list_stale_listings',
        arguments: { accountId: acc1.id, enqueueSuggestions: true, confirmed: true },
      });
      assert.notEqual(staleEnqueueConfirmed.isError, true);

      // 8. Notifications non-secret channel update preserves secret & never leaks it
      const chUpdatedRes = await client.callTool({
        name: 'notifications_update_channel',
        arguments: { channelId, enabled: false, name: 'MCP 已停用渠道', confirmed: true },
      });
      assert.notEqual(chUpdatedRes.isError, true);
      assert.equal(JSON.stringify(chUpdatedRes).includes('keep-this-channel-secret-private'), false);
      const chUpdated = parseToolText(chUpdatedRes) as { channel: { enabled: boolean; hasSecret: boolean; name: string } };
      assert.equal(chUpdated.channel.enabled, false);
      assert.equal(chUpdated.channel.hasSecret, true);
      assert.equal(chUpdated.channel.name, 'MCP 已停用渠道');
    } finally {
      await client.close();
    }

    // Verify ops:read-only key cannot run ops_list_stale_listings with enqueueSuggestions=true
    const opsReadKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ name: 'ops-read-only', scopes: ['ops:read'] }),
    });
    const opsReadKey = ((await opsReadKeyRes.json()) as { data: { secret: string } }).data.secret;
    const roClient = new Client({ name: 'ops-ro-client', version: '1.0.0' });
    await roClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${opsReadKey}` } },
    }));
    try {
      const roEnqueueDenied = await roClient.callTool({
        name: 'ops_list_stale_listings',
        arguments: { accountId: acc1.id, enqueueSuggestions: true, confirmed: true },
      });
      assert.equal(roEnqueueDenied.isError, true);
      assert.equal((parseToolText(roEnqueueDenied).error as { code: string }).code, 'API_KEY_SCOPE_FORBIDDEN');
    } finally {
      await roClient.close();
    }

    // Verify restricted API key cannot touch Account 2's market rule, order ledger, or inventory aging via MCP
    const prod2 = await runtime.store.createProduct({ adminId, accountId: acc2.id, title: '账号二商品', priceMinor: 5500, status: 'published' });
    await runtime.opsLedger.upsertProductCostProfile({ adminId, productId: prod2.id, purchaseCostMinor: 3000, quantityOnHand: 1, requestId: 'mcp-r1', traceId: 'mcp-t1' });
    const order2 = await runtime.store.createOrder({
      adminId,
      order: {
        orderNo: 'MCP-ORD-ACC2',
        accountId: acc2.id,
        buyerId: 'buyer_acc2',
        itemId: 'item_acc2',
        itemTitle: '账号二商品',
        productId: prod2.id,
        amountMinor: 5500,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
      },
    });
    await runtime.market.updateAccountPolicy({ adminId, accountId: acc2.id, allowMarketScan: true, requestId: 'mcp-r2', traceId: 'mcp-t2' });
    const rule2 = await runtime.market.createRule({ adminId, monitorAccountId: acc2.id, name: '账号二监控', ruleType: 'keyword_search', queryKeyword: 'ipad', requestId: 'mcp-r3', traceId: 'mcp-t3' });

    const restrictedMcpKeyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'mcp-restricted-acc1',
        scopes: ['market:read', 'market:write', 'ops:read', 'ops:write'],
        accountIds: [acc1.id],
      }),
    });
    const restrictedMcpKey = ((await restrictedMcpKeyRes.json()) as { data: { secret: string } }).data.secret;
    const restrictedClient = new Client({ name: 'restricted-mcp-client', version: '1.0.0' });
    await restrictedClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${restrictedMcpKey}` } },
    }));
    try {
      const agingMasked = await restrictedClient.callTool({ name: 'ops_get_inventory_aging', arguments: {} });
      assert.notEqual(agingMasked.isError, true);
      assert.equal(JSON.stringify(agingMasked).includes(acc2.id), false);

      const orderCostBlocked = await restrictedClient.callTool({
        name: 'ops_update_order_cost',
        arguments: { orderId: order2.id, itemCostYuan: 10, confirmed: true },
      });
      assert.equal(orderCostBlocked.isError, true);
      assert.equal((parseToolText(orderCostBlocked).error as { code: string }).code, 'FORBIDDEN');

      const ruleDelBlocked = await restrictedClient.callTool({
        name: 'market_delete_rule',
        arguments: { ruleId: rule2.id, confirmed: true },
      });
      assert.equal(ruleDelBlocked.isError, true);
      assert.equal((parseToolText(ruleDelBlocked).error as { code: string }).code, 'FORBIDDEN');
    } finally {
      await restrictedClient.close();
    }

    // Verify stdio HTTP proxy parity on new product draft CRUD & auto-reply settings
    const stdioScript = fileURLToPath(new URL('../dist/mcp-stdio.js', import.meta.url));
    const stdioTransport = new StdioClientTransport({
      command: process.execPath,
      args: [stdioScript],
      env: { ...process.env, FISHAGENT_API_URL: baseUrl, FISHAGENT_API_KEY: apiKeySecret },
      stderr: 'pipe',
    });
    const stdioClient = new Client({ name: 'full-domain-stdio-client', version: '1.0.0' });
    await stdioClient.connect(stdioTransport);
    try {
      const stdioListed = await stdioClient.listTools();
      assert.equal(stdioListed.tools.length, 103);

      const d = parseToolText(await stdioClient.callTool({
        name: 'shop_create_product_draft',
        arguments: { accountId: acc1.id, title: 'Stdio 草稿', priceYuan: 12.34, confirmed: true },
      })) as { id: string; configVersion: number; priceMinor: number };
      assert.equal(d.priceMinor, 1234);

      const u = parseToolText(await stdioClient.callTool({
        name: 'shop_update_product',
        arguments: { productId: d.id, expectedVersion: d.configVersion, title: 'Stdio 草稿更新', confirmed: true },
      })) as { title: string };
      assert.equal(u.title, 'Stdio 草稿更新');

      const del = parseToolText(await stdioClient.callTool({
        name: 'shop_delete_product_draft',
        arguments: { productId: d.id, confirmed: true },
      })) as { deleted: boolean };
      assert.equal(del.deleted, true);

      const ar = parseToolText(await stdioClient.callTool({
        name: 'shop_get_auto_reply_settings',
        arguments: { accountId: acc1.id },
      })) as { sendDelaySeconds: number };
      assert.equal(ar.sendDelaySeconds, 20);
    } finally {
      await stdioClient.close();
    }
  } finally {
    await runtime.close();
  }
});
