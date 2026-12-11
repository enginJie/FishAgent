import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { computeNextDigestRunAt, renderDigestMarkdown } from '../src/ops-digest-domain.js';

function createTestConfig() {
  return {
    ...loadConfig(),
    port: 0,
    host: '127.0.0.1',
    allowInMemory: true,
    databaseUrl: undefined,
    redisUrl: undefined,
    xianyuQrMode: 'stub' as const,
    xianyuVerificationBrowserMode: 'disabled' as const,
    xianyuVerificationRemoteEnabled: false,
    xianyuPasswordLoginEnabled: false,
    autoReplyModelEnabled: false,
    autoReplySendMode: 'simulate' as const,
  };
}

test('VS-6 unit: computeNextDigestRunAt aligns daily and weekly schedules accurately in Asia/Shanghai', () => {
  // 2026-12-11T12:00:00Z = 2026-12-11 20:00 Asia/Shanghai (Friday)
  const nowMs = Date.parse('2026-12-11T12:00:00.000Z');
  const sameDay = computeNextDigestRunAt({ cadence: 'daily', sendHour: 21, sendMinute: 30, timezone: 'Asia/Shanghai' }, nowMs);
  assert.equal(sameDay, '2026-12-11T13:30:00.000Z');

  // Target earlier today -> tomorrow 09:00 Beijing = 01:00Z next day
  const nextDay = computeNextDigestRunAt({ cadence: 'daily', sendHour: 9, sendMinute: 0, timezone: 'Asia/Shanghai' }, nowMs);
  assert.equal(nextDay, '2026-12-12T01:00:00.000Z');

  // Weekly Monday 09:00 Beijing -> 2026-12-14 01:00Z
  const nextMonday = computeNextDigestRunAt({ cadence: 'weekly', sendHour: 9, sendMinute: 0, weekday: 1, timezone: 'Asia/Shanghai' }, nowMs);
  assert.equal(nextMonday, '2026-12-14T01:00:00.000Z');
});

test('VS-6 E2E: physical vs virtual digest aggregation, coupon low-stock cooldown alerts, scheduled worker & MCP tools', async () => {
  const runtime = createApp(createTestConfig());
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const boot = await runtime.auth.bootstrap({
      email: 'ops-vs6@example.com',
      password: 'Password123!',
      displayName: 'VS6 Admin',
      requestId: 'req-boot',
      traceId: 'trc-boot',
    });
    const adminId = boot.admin.id;
    const account = await runtime.accounts.create({
      adminId,
      platform: 'xianyu',
      displayName: '混合运营主号',
      sellerRef: '55667788',
      requestId: 'req-acc',
      traceId: 'trc-acc',
    });

    await runtime.notifications.createChannel({
      adminId,
      name: 'Hermes Digest & Stock',
      kind: 'hermes_inbox',
      enabled: true,
      eventTypes: ['ops.daily_digest', 'coupon.low_stock'],
      config: {},
      requestId: 'req-ch',
      traceId: 'trc-ch',
    });

    // Seed 1 physical product + 1 virtual product
    const physicalProd = await runtime.products.create({
      adminId,
      accountId: account.id,
      title: '二手 Mac mini M4',
      priceMinor: 380000,
      requestId: 'req-p1',
      traceId: 'trc-p1',
    });
    const virtualProd = await runtime.products.create({
      adminId,
      accountId: account.id,
      title: '影音年卡自动发卡密',
      priceMinor: 9900,
      requestId: 'req-p2',
      traceId: 'trc-p2',
    });
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: physicalProd.id,
      goodsKind: 'physical',
      requestId: 'req-pp1',
      traceId: 'trc-pp1',
    });
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: virtualProd.id,
      goodsKind: 'virtual',
      requestId: 'req-pp2',
      traceId: 'trc-pp2',
    });

    // Seed 2 paid orders (1 physical, 1 virtual)
    const nowIso = new Date().toISOString();
    await runtime.store.createOrder({
      adminId,
      order: {
        accountId: account.id,
        orderNo: 'ORD-PHYS-1',
        buyerId: 'buyer-1',
        buyerName: '买家甲',
        itemId: 'item-p1',
        itemTitle: physicalProd.title,
        amountMinor: 375000,
        paymentStatus: 'paid',
        orderStatus: 'completed',
        deliveryStatus: 'delivered',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
        productId: physicalProd.id,
        source: 'local',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });
    await runtime.store.createOrder({
      adminId,
      order: {
        accountId: account.id,
        orderNo: 'ORD-VIRT-1',
        buyerId: 'buyer-2',
        buyerName: '买家乙',
        itemId: 'item-v1',
        itemTitle: virtualProd.title,
        amountMinor: 9900,
        paymentStatus: 'paid',
        orderStatus: 'completed',
        deliveryStatus: 'delivered',
        afterSalesStatus: 'none',
        deliveryType: 'coupon_only',
        productId: virtualProd.id,
        source: 'local',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });

    // Seed 1 virtual coupon batch with only 2 available items -> triggers low stock alert (threshold 5)
    const batch = await runtime.coupons.create({
      adminId,
      accountId: account.id,
      label: '影音年卡池',
      purpose: 'text',
      requestId: 'req-b1',
      traceId: 'trc-b1',
    });
    await runtime.store.importCouponItems({
      adminId,
      batchId: batch.id,
      contents: ['CARD-001', 'CARD-002'],
    });
    await runtime.opsDigest.upsertCouponStockAlertRule({
      adminId,
      batchId: batch.id,
      enabled: true,
      lowStockThreshold: 5,
      lowDaysThreshold: 3,
      cooldownHours: 12,
      requestId: 'req-sr',
      traceId: 'trc-sr',
    });

    // 1. Low stock check fires once, then suppresses within cooldown window
    const check1 = await runtime.opsDigest.checkAndNotifyLowStock({ adminId });
    assert.equal(check1.lowStockBatches.length, 1);
    assert.equal(check1.lowStockBatches[0]!.availableCount, 2);
    assert.equal(check1.alerted, 1);

    const check2 = await runtime.opsDigest.checkAndNotifyLowStock({ adminId });
    assert.equal(check2.alerted, 0, 'second stock alert within cooldown window must be suppressed');

    // 2. Digest summary accurately splits physical vs virtual revenue and includes low-stock batch
    const preview = await runtime.opsDigest.previewDigest({ adminId, windowHours: 24 });
    assert.equal(preview.summary.orders.paidCount, 2);
    assert.equal(preview.summary.orders.physicalCount, 1);
    assert.equal(preview.summary.orders.physicalRevenueMinor, 375000);
    assert.equal(preview.summary.orders.virtualCount, 1);
    assert.equal(preview.summary.orders.virtualRevenueMinor, 9900);
    assert.equal(preview.summary.lowStockBatches.length, 1);
    assert.match(renderDigestMarkdown(preview.summary), /实物\/二手：1 单（¥3750\.00）｜虚拟\/卡密：1 单（¥99\.00）/);
    assert.match(preview.markdownBody, /影音年卡池/);

    // 3. Schedule + OpsDigestAndStockWorker fires when due
    const sched = await runtime.opsDigest.createSchedule({
      adminId,
      name: '每日晚报',
      cadence: 'daily',
      sendHour: 21,
      sendMinute: 30,
      timezone: 'Asia/Shanghai',
      requestId: 'req-sched',
      traceId: 'trc-sched',
    });
    // Force nextRunAt to past to simulate worker wakeup
    await runtime.opsDigestRepository.updateSchedule(adminId, sched.id, {
      nextRunAt: new Date(Date.now() - 60_000).toISOString(),
    });
    const workerOutcome = await runtime.opsDigestWorker.pollOnce();
    assert.equal(workerOutcome.digestsSent, 1);

    const inbox = await runtime.notifications.pollInbox(adminId, { limit: 10 });
    assert.ok(inbox.some((d) => d.eventType === 'coupon.low_stock'));
    assert.ok(inbox.some((d) => d.eventType === 'ops.daily_digest'));

    // 4. Verify MCP ops_get_business_summary, ops_check_coupon_stock, and ops_send_digest_now confirmation gate
    const apiKey = await runtime.apiKeys.create({
      adminId,
      name: 'vs6-mcp',
      scopes: ['ops:read', 'ops:write'],
      requestId: 'req-k',
      traceId: 'trc-k',
    });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${apiKey.secret}` } },
    });
    const client = new Client({ name: 'vs6-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const summaryRes = await client.callTool({ name: 'ops_get_business_summary', arguments: { windowHours: 24 } });
      assert.ok(!summaryRes.isError);
      const parsedSummary = JSON.parse((summaryRes.content as Array<{ text: string }>)[0]!.text);
      assert.equal(parsedSummary.summary.orders.paidCount, 2);

      const stockRes = await client.callTool({ name: 'ops_check_coupon_stock', arguments: {} });
      assert.ok(!stockRes.isError);
      const parsedStock = JSON.parse((stockRes.content as Array<{ text: string }>)[0]!.text);
      assert.equal(parsedStock.items.length, 1);

      const blockedSend = await client.callTool({ name: 'ops_send_digest_now', arguments: { confirmed: false } });
      assert.equal(blockedSend.isError, true);
      assert.match(JSON.stringify(blockedSend), /CONFIRMATION_REQUIRED/);
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    await runtime.close();
  }
});
