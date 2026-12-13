import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  XianyuListingOpsAdapter,
  buildRemoteEditPayload,
  summarizeRemoteEditDetail,
  type RemoteItemEditPatch,
  type XianyuListingOpsPort,
} from '../src/xianyu-listing-ops.js';
import type { XianyuMtopClient } from '../src/xianyu-mtop.js';
import type { XianyuMarketSearchPort } from '../src/xianyu-market-search.js';

function parseToolText(result: { content?: unknown }): Record<string, unknown> {
  const parts = Array.isArray(result.content) ? result.content : [];
  const text = parts
    .filter((p): p is { type: string; text: string } => Boolean(p && typeof p === 'object' && 'text' in p))
    .map((p) => p.text)
    .join('\n');
  return JSON.parse(text) as Record<string, unknown>;
}

const SAMPLE_EDIT_DETAIL: Record<string, unknown> = {
  bizcode: 'pcMainPublish',
  publishScene: 'pcMainPublish',
  freebies: 'false',
  itemType: 'b',
  itemTextDTO: {
    title: '旧标题 Mac mini M4 16+256',
    desc: '自用成色极佳，箱说全',
  },
  itemPriceDTO: {
    priceInCent: '369900',
    origPriceInCent: '449900',
  },
  itemPostFeeDTO: {
    canFreeShipping: 'true',
    supportFreight: 'false',
    onlyTakeSelf: 'false',
    postPriceInCent: '0',
  },
  itemCatDTO: {
    catId: 50025387,
    catName: '台式电脑/一体机',
  },
  itemAddrDTO: {
    prov: '四川',
    city: '成都',
    area: '高新区',
  },
  imageInfoDOList: [
    { url: 'https://img.alicdn.com/bao/uploaded/item-1.jpg', width: 1080, height: 1080 },
  ],
  itemProperties: [{ propertyName: '成色', valueName: '99新' }],
  itemSkuList: [],
  itemLabelExtList: [],
  userRightsProtocols: [{ code: '7day', enable: 'false' }],
  asyncSecurityInfo: { token: 'sec-1' },
};

test('buildRemoteEditPayload & summarizeRemoteEditDetail normalize Goofish DTOs and apply edits cleanly', () => {
  const summary = summarizeRemoteEditDetail('1105121955103', SAMPLE_EDIT_DETAIL);
  assert.equal(summary.itemId, '1105121955103');
  assert.equal(summary.title, '旧标题 Mac mini M4 16+256');
  assert.equal(summary.priceMinor, 369900);
  assert.equal(summary.originalPriceMinor, 449900);
  assert.equal(summary.postageMode, 'free');
  assert.equal(summary.categoryId, '50025387');
  assert.deepEqual(summary.imageUrls, ['https://img.alicdn.com/bao/uploaded/item-1.jpg']);

  const payload = buildRemoteEditPayload(
    SAMPLE_EDIT_DETAIL,
    '1105121955103',
    {
      title: '新标题 Mac mini M4 国行在保',
      description: '已降价急出，支持验货宝',
      priceMinor: 349900,
      postageMode: 'fixed',
      postageMinor: 1800,
    },
    { uniqueCode: 'fixed-unique-code-123' },
  );

  assert.equal(payload.sourceId, '1105121955103');
  assert.equal(payload.uniqueCode, 'fixed-unique-code-123');
  assert.equal(payload.freebies, false);
  assert.equal((payload.itemTextDTO as Record<string, unknown>).title, '新标题 Mac mini M4 国行在保');
  assert.equal((payload.itemTextDTO as Record<string, unknown>).desc, '已降价急出，支持验货宝');
  assert.equal((payload.itemPriceDTO as Record<string, unknown>).priceInCent, '349900');
  assert.equal((payload.itemPostFeeDTO as Record<string, unknown>).canFreeShipping, false);
  assert.equal((payload.itemPostFeeDTO as Record<string, unknown>).postPriceInCent, '1800');
  assert.deepEqual(payload.userRightsProtocols, [{ code: '7day', enable: false }]);
  assert.deepEqual(payload.asyncSecurityInfo, { token: 'sec-1' });
});

test('XianyuListingOpsAdapter routes verified MTOP APIs, handles already-polished, and falls back on reprice', async () => {
  const calls: Array<{ api: string; version: string; data: Record<string, unknown> }> = [];
  const fakeMtop = {
    async callApi(
      _adminId: string,
      _accountId: string,
      api: string,
      version: string,
      data: Record<string, unknown>,
    ) {
      calls.push({ api, version, data });
      if (api === 'mtop.taobao.idle.item.polish') {
        return { success: false, errorCode: 'IDLEITEM_POLISH_AGAIN', message: '今天已经擦亮过了' };
      }
      if (api === 'mtop.taobao.idle.item.downshelf') {
        return { success: true, response: { ret: ['SUCCESS::调用成功'], data: { success: true } } };
      }
      if (api === 'mtop.idle.pc.idleitem.editDetail') {
        return { success: true, response: { ret: ['SUCCESS::调用成功'], data: SAMPLE_EDIT_DETAIL } };
      }
      if (api === 'mtop.idle.pc.idleitem.edit') {
        return { success: true, response: { ret: ['SUCCESS::调用成功'], data: { itemId: data.sourceId } } };
      }
      if (api === 'mtop.alibaba.idle.seller.pc.item.delete') {
        return { success: true, response: { ret: ['SUCCESS::调用成功'], data: { success: true } } };
      }
      if (api === 'mtop.idle.pc.idleitem.updateprice') {
        return { success: false, errorCode: 'FAIL_SYS_API_NOT_FOUND', message: 'API_NOT_FOUND' };
      }
      return { success: true };
    },
  } as unknown as XianyuMtopClient;

  const adapter = new XianyuListingOpsAdapter(fakeMtop);

  // 1. Polish uses v2.0 and treats IDLEITEM_POLISH_AGAIN as idempotent success
  const polish = await adapter.polishItem({ adminId: 'a1', accountId: 'acc1', externalItemId: '9001' });
  assert.equal(polish.success, true);
  assert.equal(polish.alreadyPolished, true);
  assert.equal(calls[0].api, 'mtop.taobao.idle.item.polish');
  assert.equal(calls[0].version, '2.0');

  // 2. Downshelf uses v2.0
  const down = await adapter.downshelfItem({ adminId: 'a1', accountId: 'acc1', externalItemId: '9001' });
  assert.equal(down.success, true);
  assert.equal(calls[1].api, 'mtop.taobao.idle.item.downshelf');
  assert.equal(calls[1].version, '2.0');
  assert.deepEqual(calls[1].data, { itemId: '9001' });

  // 3. updateItemPrice falls back to editDetail -> edit when updateprice is unavailable
  const reprice = await adapter.updateItemPrice({ adminId: 'a1', accountId: 'acc1', externalItemId: '9001', targetPriceMinor: 339900 });
  assert.equal(reprice.success, true);
  assert.deepEqual(
    calls.slice(2, 5).map((c) => c.api),
    ['mtop.idle.pc.idleitem.updateprice', 'mtop.idle.pc.idleitem.editDetail', 'mtop.idle.pc.idleitem.edit'],
  );
  assert.equal((calls[4].data.itemPriceDTO as Record<string, unknown>).priceInCent, '339900');

  // 4. Remote delete uses seller pc delete API
  const del = await adapter.deleteRemoteItem({ adminId: 'a1', accountId: 'acc1', externalItemId: '9001' });
  assert.equal(del.success, true);
  assert.equal(calls[5].api, 'mtop.alibaba.idle.seller.pc.item.delete');
  assert.deepEqual(calls[5].data, { itemId: '9001', draftId: null });
});

function parseSetCookies(setCookieHeaders: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) result[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return result;
}

async function bootApp(options: { listingOpsPort?: XianyuListingOpsPort; marketSearchPort?: XianyuMarketSearchPort } = {}) {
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
  const runtime = createApp(config, options);
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': `boot-${Date.now()}-${Math.random()}` },
    body: JSON.stringify({ email: 'lifecycle-owner@example.com', password: 'Password123!', displayName: '站长' }),
  });
  assert.equal(bootRes.status, 200);
  const bootBody = (await bootRes.json()) as { data: { profile: { id: string } } };
  const cookies = parseSetCookies(bootRes.headers.getSetCookie());
  const cookie = `session_id=${cookies.session_id}; csrf_token=${cookies.csrf_token}`;
  const csrf = cookies.csrf_token!;
  return { runtime, baseUrl, adminId: bootBody.data.profile.id, cookie, csrf };
}

test('Remote product lifecycle HTTP + MCP E2E: hard-floor guard, downshelf, reshelf, remote-delete order guard, account isolation', async () => {
  const remoteOpsLog: Array<{ op: string; itemId: string; patch?: RemoteItemEditPatch }> = [];
  const fakeListingOps: XianyuListingOpsPort = {
    async polishItem({ externalItemId }) {
      remoteOpsLog.push({ op: 'polish', itemId: externalItemId });
      return { success: true, riskTriggered: false };
    },
    async updateItemPrice({ externalItemId, targetPriceMinor }) {
      remoteOpsLog.push({ op: 'reprice', itemId: externalItemId, patch: { priceMinor: targetPriceMinor } });
      return { success: true, riskTriggered: false };
    },
    async downshelfItem({ externalItemId }) {
      remoteOpsLog.push({ op: 'downshelf', itemId: externalItemId });
      return { success: true, riskTriggered: false };
    },
    async fetchItemEditDetail({ externalItemId }) {
      remoteOpsLog.push({ op: 'editDetail', itemId: externalItemId });
      return {
        success: true,
        riskTriggered: false,
        summary: summarizeRemoteEditDetail(externalItemId, SAMPLE_EDIT_DETAIL),
        rawEditDetail: SAMPLE_EDIT_DETAIL,
      };
    },
    async editRemoteItem({ externalItemId, patch }) {
      remoteOpsLog.push({ op: 'edit', itemId: externalItemId, patch });
      return { success: true, riskTriggered: false };
    },
    async reshelfItem({ externalItemId, patch }) {
      remoteOpsLog.push({ op: 'reshelf', itemId: externalItemId, patch });
      return { success: true, riskTriggered: false };
    },
    async deleteRemoteItem({ externalItemId }) {
      remoteOpsLog.push({ op: 'delete', itemId: externalItemId });
      return { success: true, riskTriggered: false };
    },
  };

  const { runtime, baseUrl, adminId, cookie, csrf } = await bootApp({ listingOpsPort: fakeListingOps });

  try {
    const acc1 = await runtime.store.createAccount({ adminId, platform: 'xianyu', sellerRef: 'seller-r1', displayName: '主号', status: 'active' });
    const acc2 = await runtime.store.createAccount({ adminId, platform: 'xianyu', sellerRef: 'seller-r2', displayName: '副号', status: 'active' });

    const pubProd = await runtime.store.createProduct({
      adminId,
      accountId: acc1.id,
      externalProductRef: '1105121955103',
      title: '美区苹果礼品卡 20美元',
      description: '旧描述',
      priceMinor: 15000,
      status: 'published',
      source: 'xianyu',
    });
    const draftProd = await runtime.store.createProduct({
      adminId,
      accountId: acc1.id,
      title: '本地未发布草稿',
      priceMinor: 1990,
      status: 'draft',
      source: 'local',
    });
    const acc2Prod = await runtime.store.createProduct({
      adminId,
      accountId: acc2.id,
      externalProductRef: '2200000000001',
      title: '副号已上架商品',
      priceMinor: 8800,
      status: 'published',
      source: 'xianyu',
    });

    // Configure hardFloor = ¥140.00 on pubProd
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: pubProd.id,
      goodsKind: 'physical',
      firstOfferFloorMinor: 14500,
      hardFloorMinor: 14000,
      requestId: 'seed-floor',
      traceId: 'seed-floor',
    });

    // Create acc1-scoped API Key
    const keyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Remote Lifecycle MCP Key',
        scopes: ['products:read', 'products:write'],
        accountIds: [acc1.id],
      }),
    });
    assert.equal(keyRes.status, 201);
    const keyJson = (await keyRes.json()) as { data: { secret: string } };
    const apiKey = keyJson.data.secret;

    const client = new Client({ name: 'remote-lifecycle-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiKey}` } },
    });
    await client.connect(transport);

    try {
      // 1. Read remote edit detail
      const editDetail = parseToolText(await client.callTool({
        name: 'shop_get_product_remote_edit_detail',
        arguments: { productId: pubProd.id },
      })) as { itemId: string; remoteDetail: { title: string; priceMinor: number } };
      assert.equal(editDetail.itemId, '1105121955103');
      assert.equal(editDetail.remoteDetail.priceMinor, 369900);

      // 2. Remote edit blocked when below hardFloor (¥130 < ¥140)
      const belowFloor = await client.callTool({
        name: 'shop_edit_remote_product',
        arguments: { productId: pubProd.id, priceYuan: 130, confirmed: true },
      });
      assert.equal(belowFloor.isError, true);
      assert.equal((parseToolText(belowFloor).error as { code: string }).code, 'PRICE_BELOW_HARD_FLOOR');

      // 3. Remote edit succeeds above hardFloor and syncs local DB
      const edited = parseToolText(await client.callTool({
        name: 'shop_edit_remote_product',
        arguments: { productId: pubProd.id, title: '改价后商品标题', priceYuan: 145.5, confirmed: true },
      })) as { action: string; product: { title: string; priceMinor: number } };
      assert.equal(edited.action, 'remote_edit');
      assert.equal(edited.product.title, '改价后商品标题');
      assert.equal(edited.product.priceMinor, 14550);

      // 4. Downshelf rejects unpublished local draft
      const draftDown = await client.callTool({
        name: 'shop_downshelf_product',
        arguments: { productId: draftProd.id, confirmed: true },
      });
      assert.equal(draftDown.isError, true);
      assert.equal((parseToolText(draftDown).error as { code: string }).code, 'PRODUCT_NOT_PUBLISHED');

      // 5. Downshelf succeeds on published product and sets local status -> archived
      const down = parseToolText(await client.callTool({
        name: 'shop_downshelf_product',
        arguments: { productId: pubProd.id, reason: '风控下架礼品卡', confirmed: true },
      })) as { action: string; product: { status: string } };
      assert.equal(down.action, 'downshelf');
      assert.equal(down.product.status, 'archived');

      // 6. Reshelf brings product back to published with updated price
      const reshelf = parseToolText(await client.callTool({
        name: 'shop_reshelf_product',
        arguments: { productId: pubProd.id, priceYuan: 148, confirmed: true },
      })) as { action: string; product: { status: string; priceMinor: number } };
      assert.equal(reshelf.action, 'reshelf');
      assert.equal(reshelf.product.status, 'published');
      assert.equal(reshelf.product.priceMinor, 14800);

      // 7. Remote delete blocked when product has an open/active order
      await runtime.store.createOrder({
        adminId,
        order: {
          orderNo: 'ORD-ACTIVE-001',
          accountId: acc1.id,
          buyerId: 'buyer-a',
          itemId: '1105121955103',
          productId: pubProd.id,
          itemTitle: '改价后商品标题',
          amountMinor: 14800,
          paymentStatus: 'paid',
          orderStatus: 'open',
          deliveryStatus: 'pending',
          afterSalesStatus: 'none',
          deliveryType: 'manual',
        },
      });
      const delBlocked = await client.callTool({
        name: 'shop_delete_remote_product',
        arguments: { productId: pubProd.id, confirmed: true },
      });
      assert.equal(delBlocked.isError, true);
      assert.equal((parseToolText(delBlocked).error as { code: string }).code, 'PRODUCT_HAS_ACTIVE_ORDERS');

      // Product with only completed order -> remote delete succeeds and archives locally
      const cleanProd = await runtime.store.createProduct({
        adminId,
        accountId: acc1.id,
        externalProductRef: '1105121955999',
        title: '可清理旧商品',
        priceMinor: 9900,
        status: 'archived',
        source: 'xianyu',
      });
      await runtime.store.createOrder({
        adminId,
        order: {
          orderNo: 'ORD-DONE-001',
          accountId: acc1.id,
          buyerId: 'buyer-b',
          itemId: '1105121955999',
          productId: cleanProd.id,
          itemTitle: '可清理旧商品',
          amountMinor: 9900,
          paymentStatus: 'paid',
          orderStatus: 'completed',
          deliveryStatus: 'delivered',
          afterSalesStatus: 'none',
          deliveryType: 'manual',
        },
      });
      const deleted = parseToolText(await client.callTool({
        name: 'shop_delete_remote_product',
        arguments: { productId: cleanProd.id, reason: '清理不再售卖商品', confirmed: true },
      })) as { action: string; product: { status: string } };
      assert.equal(deleted.action, 'remote_delete');
      assert.equal(deleted.product.status, 'archived');

      // 8. Cross-account isolation: acc1 key cannot touch acc2 product
      const crossDown = await client.callTool({
        name: 'shop_downshelf_product',
        arguments: { productId: acc2Prod.id, confirmed: true },
      });
      assert.equal(crossDown.isError, true);
      assert.equal((parseToolText(crossDown).error as { code: string }).code, 'FORBIDDEN');

      assert.deepEqual(
        remoteOpsLog.map((x) => x.op),
        ['editDetail', 'edit', 'downshelf', 'reshelf', 'delete'],
      );
    } finally {
      await client.close();
    }
  } finally {
    await runtime.close();
  }
});

test('MarketService auto-pauses monitor rules when account returns SESSION_EXPIRED', async () => {
  const expiredSearchPort: XianyuMarketSearchPort = {
    async searchItems() {
      return {
        success: false,
        items: [],
        riskTriggered: false,
        errorCode: 'SESSION_EXPIRED',
        message: '账号登录已过期，请重新扫码登录',
      };
    },
    async fetchItemDetail() {
      return { success: false, riskTriggered: false, errorCode: 'SESSION_EXPIRED', message: 'expired' };
    },
  };
  const { runtime, adminId } = await bootApp({ marketSearchPort: expiredSearchPort });
  try {
    const acc = await runtime.store.createAccount({ adminId, platform: 'xianyu', sellerRef: 'seller-exp', displayName: '过期主号', status: 'active' });
    await runtime.market.updateAccountPolicy({
      adminId,
      accountId: acc.id,
      allowMarketScan: true,
      requestId: 'pol-1',
      traceId: 'pol-1',
    });
    const rule = await runtime.market.createRule({
      adminId,
      monitorAccountId: acc.id,
      name: 'Mac mini 过期保护测试',
      ruleType: 'keyword_search',
      queryKeyword: 'Mac mini M4',
      enabled: true,
      requestId: 'r-1',
      traceId: 'r-1',
    });

    const runResult = await runtime.market.runRuleNow(adminId, rule.id, { skipGap: true });
    assert.equal(runResult.status, 'risk_cooldown');
    assert.equal(runResult.error, 'SESSION_EXPIRED');

    // Verify rule was automatically paused so it does not keep hammering expired account!
    const refreshed = await runtime.market.listRules(adminId);
    assert.equal(refreshed.length, 1);
    assert.equal(refreshed[0].enabled, false);
    assert.match(refreshed[0].lastError ?? '', /SESSION_EXPIRED|自动暂停/);
  } finally {
    await runtime.close();
  }
});

test('Codex review regressions: reprice fallback propagates riskTriggered, hard-floor fails closed, remoteDelete paginates all orders & blocks active after-sales', async () => {
  // Regression #2: edit fallback failure propagates riskTriggered and errorCode
  const riskyMtop = {
    async callApi(_adminId: string, _accountId: string, api: string) {
      if (api === 'mtop.idle.pc.idleitem.updateprice') {
        return { success: false, errorCode: 'FAIL_SYS_API_NOT_FOUND', message: 'API_NOT_FOUND' };
      }
      if (api === 'mtop.idle.pc.idleitem.editDetail') {
        return { success: false, errorCode: 'FAIL_SYS_USER_VALIDATE', message: '需要安全验证' };
      }
      return { success: true };
    },
  } as unknown as XianyuMtopClient;
  const riskyAdapter = new XianyuListingOpsAdapter(riskyMtop);
  const repriceRisk = await riskyAdapter.updateItemPrice({
    adminId: 'a1',
    accountId: 'acc1',
    externalItemId: '9999',
    targetPriceMinor: 12000,
  });
  assert.equal(repriceRisk.success, false);
  assert.equal(repriceRisk.riskTriggered, true);
  assert.equal(repriceRisk.errorCode, 'FAIL_SYS_USER_VALIDATE');

  // Regressions #1, #3, #4 via bootApp
  const noopListingOps: XianyuListingOpsPort = {
    async polishItem() { return { success: true, riskTriggered: false }; },
    async updateItemPrice() { return { success: true, riskTriggered: false }; },
    async editRemoteItem() { return { success: true, riskTriggered: false }; },
    async deleteRemoteItem() { return { success: true, riskTriggered: false }; },
  };
  const { runtime, adminId } = await bootApp({ listingOpsPort: noopListingOps });
  try {
    const acc = await runtime.store.createAccount({ adminId, platform: 'xianyu', sellerRef: 'seller-codex', displayName: 'Codex校验号', status: 'active' });
    const prodAfterSales = await runtime.store.createProduct({
      adminId,
      accountId: acc.id,
      externalProductRef: '8800000001',
      title: '售后中商品',
      priceMinor: 20000,
      status: 'published',
      source: 'xianyu',
    });
    const prodPage2 = await runtime.store.createProduct({
      adminId,
      accountId: acc.id,
      externalProductRef: '8800000002',
      title: '第二页订单商品',
      priceMinor: 20000,
      status: 'published',
      source: 'xianyu',
    });

    // Regression #1: fail closed when pricing repository throws unexpected error
    const origGetPolicy = runtime.opsRiskPricing.getProductPricingPolicy.bind(runtime.opsRiskPricing);
    runtime.opsRiskPricing.getProductPricingPolicy = async () => {
      throw new Error('PRICING_DB_UNAVAILABLE');
    };
    await assert.rejects(
      () => runtime.productRemoteLifecycle.remoteEdit({
        adminId,
        productId: prodAfterSales.id,
        priceMinor: 15000,
        requestId: 'req-fail-closed',
        traceId: 'trace-fail-closed',
      }),
      /PRICING_DB_UNAVAILABLE/,
    );
    runtime.opsRiskPricing.getProductPricingPolicy = origGetPolicy;

    // Regression #4: completed order with active after-sales (refunding) blocks remote deletion
    await runtime.store.createOrder({
      adminId,
      order: {
        orderNo: 'ORD-AS-001',
        accountId: acc.id,
        buyerId: 'buyer-as',
        itemId: '8800000001',
        productId: prodAfterSales.id,
        itemTitle: '售后中商品',
        amountMinor: 20000,
        paymentStatus: 'paid',
        orderStatus: 'completed',
        deliveryStatus: 'delivered',
        afterSalesStatus: 'refunding',
        deliveryType: 'manual',
      },
    });
    await assert.rejects(
      () => runtime.productRemoteLifecycle.remoteDelete({
        adminId,
        productId: prodAfterSales.id,
        requestId: 'req-as-del',
        traceId: 'trace-as-del',
      }),
      (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'PRODUCT_HAS_ACTIVE_ORDERS'),
    );

    // Regression #3: active order on page 2 (>100 orders) still blocks remote deletion
    await runtime.store.createOrder({
      adminId,
      order: {
        orderNo: 'ORD-OLD-OPEN',
        accountId: acc.id,
        buyerId: 'buyer-p2',
        itemId: '8800000002',
        productId: prodPage2.id,
        itemTitle: '第二页订单商品',
        amountMinor: 20000,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    for (let i = 0; i < 105; i += 1) {
      const ts = new Date(Date.parse('2026-06-01T00:00:00.000Z') + i * 1000).toISOString();
      await runtime.store.createOrder({
        adminId,
        order: {
          orderNo: `ORD-FILLER-${i}`,
          accountId: acc.id,
          buyerId: 'buyer-filler',
          itemId: '9999999999',
          itemTitle: '无关已完成订单',
          amountMinor: 1000,
          paymentStatus: 'paid',
          orderStatus: 'completed',
          deliveryStatus: 'delivered',
          afterSalesStatus: 'none',
          deliveryType: 'manual',
          createdAt: ts,
          updatedAt: ts,
        },
      });
    }
    await assert.rejects(
      () => runtime.productRemoteLifecycle.remoteDelete({
        adminId,
        productId: prodPage2.id,
        requestId: 'req-p2-del',
        traceId: 'trace-p2-del',
      }),
      (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === 'PRODUCT_HAS_ACTIVE_ORDERS'),
    );
  } finally {
    await runtime.close();
  }
});
