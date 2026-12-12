import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { calculateOrderProfit, renderOrderLedgerCsv } from '../src/ops-ledger-domain.js';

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

test('VS-7 unit: profit math (0.6% platform fee, refund, shipping) & CSV formula injection protection', () => {
  // ¥3800 sold, ¥3200 cost, ¥18 shipping, 0.6% fee = ¥22.80 -> net profit = ¥559.20
  const res = calculateOrderProfit({
    grossRevenueMinor: 380000,
    refundMinor: 0,
    itemCostMinor: 320000,
    shippingCostMinor: 1800,
    extraCostMinor: 0,
    platformFeeBps: 60,
  });
  assert.equal(res.platformFeeMinor, 2280);
  assert.equal(res.netProfitMinor, 55920);

  // Full refund with sunk ¥12 shipping -> net profit = -¥12.00, 0 platform fee
  const refunded = calculateOrderProfit({
    grossRevenueMinor: 10000,
    refundMinor: 10000,
    itemCostMinor: 0,
    shippingCostMinor: 1200,
    extraCostMinor: 0,
    platformFeeBps: 60,
  });
  assert.equal(refunded.platformFeeMinor, 0);
  assert.equal(refunded.netProfitMinor, -1200);

  // CSV formula neutralization + UTF-8 BOM
  const csv = renderOrderLedgerCsv(
    [{
      orderId: 'o1',
      adminId: 'a1',
      accountId: 'acc1',
      orderNo: '=CMD|123',
      goodsKind: 'physical',
      grossRevenueMinor: 10000,
      refundMinor: 0,
      itemCostMinor: 5000,
      shippingCostMinor: 1200,
      extraCostMinor: 0,
      platformFeeMinor: 60,
      netProfitMinor: 3740,
      costConfidence: 'exact',
      manualOverride: false,
      note: '+formula',
      orderCreatedAt: '2026-12-11T00:00:00Z',
      updatedAt: '2026-12-11T00:00:00Z',
    }],
    new Map([['acc1', '主号']]),
  );
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes("'=CMD|123"));
  assert.ok(csv.includes("'+formula"));
});

test('VS-7 E2E: physical + virtual cost linkage, 0.6% fee ledger, aging report, digest profit snippet, CSV & MCP tools', async () => {
  const runtime = createApp(createTestConfig());
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const boot = await runtime.auth.bootstrap({
      email: 'ops-vs7@example.com',
      password: 'Password123!',
      displayName: 'VS7 Admin',
      requestId: 'req-boot',
      traceId: 'trc-boot',
    });
    const adminId = boot.admin.id;
    const account = await runtime.accounts.create({
      adminId,
      platform: 'xianyu',
      displayName: '账本测试号',
      sellerRef: '11223344',
      requestId: 'req-acc',
      traceId: 'trc-acc',
    });

    // 1. Physical product with ¥3000 purchase + ¥50 refurbish + ¥15 shipping, acquired 20 days ago
    const physProd = await runtime.products.create({
      adminId,
      accountId: account.id,
      title: 'Mac mini M4 16+256',
      priceMinor: 380000,
      requestId: 'req-p1',
      traceId: 'trc-p1',
    });
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: physProd.id,
      goodsKind: 'physical',
      requestId: 'req-pp1',
      traceId: 'trc-pp1',
    });
    await runtime.opsLedger.upsertProductCostProfile({
      adminId,
      productId: physProd.id,
      purchaseCostMinor: 300000,
      refurbishCostMinor: 5000,
      defaultShippingCostMinor: 1500,
      quantityOnHand: 2,
      acquiredAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
      sourceNote: '捡漏收货',
      requestId: 'req-pc1',
      traceId: 'trc-pc1',
    });

    // 2. Virtual product bound to a coupon batch with ¥40 unit cost
    const virtProd = await runtime.products.create({
      adminId,
      accountId: account.id,
      title: '会员年卡密',
      priceMinor: 8900,
      requestId: 'req-p2',
      traceId: 'trc-p2',
    });
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: virtProd.id,
      goodsKind: 'virtual',
      requestId: 'req-pp2',
      traceId: 'trc-pp2',
    });
    const batch = await runtime.coupons.create({
      adminId,
      accountId: account.id,
      label: '年卡货源A',
      purpose: 'text',
      requestId: 'req-b1',
      traceId: 'trc-b1',
    });
    await runtime.store.importCouponItems({ adminId, batchId: batch.id, contents: ['C1', 'C2', 'C3'] });
    await runtime.store.bindCouponBatch({ adminId, batchId: batch.id, productId: virtProd.id, priority: 1 });
    await runtime.opsLedger.upsertCouponBatchCost({
      adminId,
      batchId: batch.id,
      unitCostMinor: 4000,
      supplierNote: '渠道A',
      requestId: 'req-bc1',
      traceId: 'trc-bc1',
    });

    // 3. Two paid orders
    const nowIso = new Date().toISOString();
    const oPhys = await runtime.store.createOrder({
      adminId,
      order: {
        accountId: account.id,
        orderNo: 'ORD-L-PHYS',
        buyerId: 'b1',
        buyerName: '买家1',
        itemId: 'i1',
        itemTitle: physProd.title,
        amountMinor: 370000,
        paymentStatus: 'paid',
        orderStatus: 'completed',
        deliveryStatus: 'delivered',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
        productId: physProd.id,
        source: 'local',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });
    await runtime.store.createOrder({
      adminId,
      order: {
        accountId: account.id,
        orderNo: 'ORD-L-VIRT',
        buyerId: 'b2',
        buyerName: '买家2',
        itemId: 'i2',
        itemTitle: virtProd.title,
        amountMinor: 8900,
        paymentStatus: 'paid',
        orderStatus: 'completed',
        deliveryStatus: 'delivered',
        afterSalesStatus: 'none',
        deliveryType: 'coupon_only',
        productId: virtProd.id,
        source: 'local',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });

    // Verify profit summary & physical/virtual split
    const summary = await runtime.opsLedger.getProfitSummary({ adminId });
    assert.equal(summary.totals.orderCount, 2);
    // Physical: 370000 - 305000 (cost) - 1500 (ship) - 2220 (0.6%) = 61280
    assert.equal(summary.byGoodsKind.physical.netProfitMinor, 61280);
    // Virtual: 8900 - 4000 (batch unit cost) - 0 (ship) - 53 (0.6% rounded) = 4847
    assert.equal(summary.byGoodsKind.virtual.netProfitMinor, 4847);
    assert.equal(summary.totals.netProfitMinor, 61280 + 4847);
    assert.equal(summary.totals.missingCostOrderCount, 0);

    // Verify VS-6 digest now automatically includes real profit snippet!
    const digestPreview = await runtime.opsDigest.previewDigest({ adminId, windowHours: 24 });
    assert.ok(digestPreview.summary.profit);
    assert.equal(digestPreview.summary.profit.netProfitMinor, 61280 + 4847);
    assert.match(digestPreview.markdownBody, /利润账本摘要/);

    // Verify inventory aging & tied-up capital
    const aging = await runtime.opsLedger.getInventoryAging(adminId);
    assert.equal(aging.physical.totalUnits, 2);
    assert.equal(aging.physical.totalCapitalMinor, 610000); // 2 * (3000+50)
    assert.equal(aging.physical.buckets.d15_30, 1);
    assert.equal(aging.virtual.totalAvailableCards, 3);
    assert.equal(aging.virtual.totalCapitalMinor, 12000); // 3 * 40

    // Verify CSV endpoint & MCP tools
    const apiKey = await runtime.apiKeys.create({
      adminId,
      name: 'vs7-mcp',
      scopes: ['ops:read', 'ops:write'],
      requestId: 'req-k',
      traceId: 'trc-k',
    });
    const csvRes = await fetch(`${baseUrl}/api/v1/ops/ledger/export.csv`, {
      headers: { authorization: `Bearer ${apiKey.secret}` },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('ORD-L-PHYS'));
    assert.ok(csvText.includes('ORD-L-VIRT'));

    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${apiKey.secret}` } },
    });
    const client = new Client({ name: 'vs7-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const mcpProfit = await client.callTool({ name: 'ops_get_profit_summary', arguments: {} });
      assert.ok(!mcpProfit.isError);
      const parsed = JSON.parse((mcpProfit.content as Array<{ text: string }>)[0]!.text);
      assert.equal(parsed.summary.totals.netProfitMinor, 61280 + 4847);

      const unconfirmedPatch = await client.callTool({
        name: 'ops_update_order_cost',
        arguments: { orderId: oPhys.id, shippingCostYuan: 25, confirmed: false },
      });
      assert.equal(unconfirmedPatch.isError, true);
      assert.match(JSON.stringify(unconfirmedPatch), /CONFIRMATION_REQUIRED/);

      const confirmedPatch = await client.callTool({
        name: 'ops_update_order_cost',
        arguments: { orderId: oPhys.id, shippingCostYuan: 25, note: '顺丰保价', confirmed: true },
      });
      assert.ok(!confirmedPatch.isError);
      const patched = JSON.parse((confirmedPatch.content as Array<{ text: string }>)[0]!.text);
      assert.equal(patched.entry.shippingCostMinor, 2500);
      assert.equal(patched.entry.manualOverride, true);
      assert.equal(patched.entry.netProfitMinor, 61280 - 1000);
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    await runtime.close();
  }
});
