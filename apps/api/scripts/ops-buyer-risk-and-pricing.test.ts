import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { AutoReplyService, NoopAutoReplySender, type AutoReplyGenerator } from '../src/auto-reply.js';
import { formatAutoReplyContextDocument } from '../src/auto-reply-context-document.js';
import {
  computeEffectivePricingPolicy,
  detectBuyerChatRiskSignals,
  evaluateReplyPriceFloorGuard,
  normalizeBuyerRiskRef,
} from '../src/ops-domain.js';
import {
  AutomationWorkflowService,
  PersistentAutomationExecutionLedger,
  ProductAutomationService,
  type AutomationExecutionPort,
} from '../src/product-automation.js';
import { ProductAutomationTrigger, type ProductAutomationExecutionAdapter } from '../src/product-automation-trigger.js';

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

async function seedAdminAndAccount(runtime: ReturnType<typeof createApp>) {
  const bootstrapped = await runtime.auth.bootstrap({
    email: 'ops-vs5@example.com',
    password: 'Password123!',
    displayName: 'VS5 Admin',
    requestId: 'req-boot',
    traceId: 'trc-boot',
  });
  const adminId = bootstrapped.admin.id;
  const account = await runtime.accounts.create({
    adminId,
    platform: 'xianyu',
    displayName: '测试闲鱼号',
    sellerRef: '99887766',
    requestId: 'req-acc',
    traceId: 'trc-acc',
  });
  await runtime.store.updateAccount(adminId, account.id, { status: 'connected' });
  const product = await runtime.products.create({
    adminId,
    accountId: account.id,
    title: 'Mac mini M4 16+256 个人自用',
    priceMinor: 390000,
    description: '国行成色98新',
    requestId: 'req-prod',
    traceId: 'trc-prod',
  });
  return { adminId, account, product, session: bootstrapped };
}

test('VS-5 unit: buyer_ref normalization, chat risk signals, aging relaxation, and price floor guard', () => {
  assert.equal(normalizeBuyerRiskRef('2683455859@goofish'), '2683455859');
  assert.equal(normalizeBuyerRiskRef('  123456@GOOFISH  '), '123456');
  assert.equal(normalizeBuyerRiskRef('   '), undefined);

  const signals = detectBuyerChatRiskSignals('你发过来我到手刀，不满意就申请小法庭，要不加微信聊');
  assert.deepEqual(
    signals.map((s) => s.code).sort(),
    ['buyer_cut_on_delivery', 'buyer_off_platform', 'buyer_threat_court'],
  );

  // Aging relaxation calculation
  const effective = computeEffectivePricingPolicy(
    {
      productId: 'p1',
      adminId: 'a1',
      accountId: 'acc1',
      goodsKind: 'physical',
      firstOfferFloorMinor: 370000,
      hardFloorMinor: 350000,
      agingRelaxEnabled: true,
      agingDaysThreshold: 14,
      agingExtraDiscountMinor: 10000,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      listPriceMinor: 390000,
      productCreatedAt: '2026-01-01T00:00:00.000Z',
      nowMs: Date.parse('2026-01-20T00:00:00.000Z'),
    },
  );
  assert.equal(effective.agingRelaxApplied, true);
  assert.equal(effective.effectiveHardFloorMinor, 340000);
  assert.equal(effective.effectiveFirstOfferFloorMinor, 360000);

  // Price floor guard matrix (hardFloor = ¥3500)
  const floor = { effectiveHardFloorMinor: 350000, hardFloorMinor: 350000 };
  // Must BLOCK below-floor commitments
  assert.equal(evaluateReplyPriceFloorGuard('行吧，3200给你，直接拍吧', floor).allowed, false);
  assert.equal(evaluateReplyPriceFloorGuard('最低3400包邮给你', floor).allowed, false);
  assert.equal(evaluateReplyPriceFloorGuard('好的，改价3100元你拍下', floor).allowed, false);
  assert.equal(evaluateReplyPriceFloorGuard('¥3499 可以拿走', floor).allowed, false);

  // Must ALLOW refusals, discount deltas, shipping fees, spec numbers, and above-floor quotes
  assert.equal(evaluateReplyPriceFloorGuard('不好意思，3200出不了，最低3550可以', floor).allowed, true);
  assert.equal(evaluateReplyPriceFloorGuard('可以给你优惠100元，到手3600', floor).allowed, true);
  assert.equal(evaluateReplyPriceFloorGuard('顺丰运费大概25元，主机3600可以', floor).allowed, true);
  assert.equal(evaluateReplyPriceFloorGuard('16G 256G 版本 3600可以拍', floor).allowed, true);
  assert.equal(evaluateReplyPriceFloorGuard('不能低于3500，目前最低3500成交', floor).allowed, true);
});

test('VS-5: buyer blacklist blocks virtual coupon auto-delivery without consuming coupons and notifies Hermes inbox', async () => {
  const runtime = createApp(createTestConfig());
  try {
    const { adminId, account, product } = await seedAdminAndAccount(runtime);
    await runtime.notifications.createChannel({
      adminId,
      name: 'Hermes Risk Inbox',
      kind: 'hermes_inbox',
      enabled: true,
      eventTypes: ['buyer.risk_blocked', 'auto_reply.price_floor_blocked'],
      config: {},
      requestId: 'req-ch',
      traceId: 'trc-ch',
    });

    const batch = await runtime.coupons.create({
      adminId,
      accountId: account.id,
      label: '测试卡密池',
      purpose: 'text',
      requestId: 'req-batch',
      traceId: 'trc-batch',
    });

    await runtime.productAutomation.update({
      adminId,
      productId: product.id,
      expectedConfigVersion: product.configVersion ?? 1,
      config: {
        paidAutoDelivery: {
          enabled: true,
          couponBatchIds: [batch.id],
          autoConfirmShipment: false,
          messageTemplate: '卡密已发',
        },
      },
      requestId: 'req-auto',
      traceId: 'trc-auto',
    });

    // Blacklist buyer 777888999 (with @goofish suffix to test normalization)
    const riskEntry = await runtime.opsRiskPricing.upsertBuyerRisk({
      adminId,
      buyerRef: '777888999@goofish',
      buyerNickname: '骗卡密惯犯',
      riskLevel: 'blacklist',
      blockAutoDelivery: true,
      forceHandoff: true,
      reason: '历史订单收到卡密后恶意申请仅退款',
      tags: ['骗卡密', '恶意退款'],
      requestId: 'req-risk',
      traceId: 'trc-risk',
    });

    let reserveCalls = 0;
    const fakeExecution: ProductAutomationExecutionAdapter = {
      readiness: 'ready',
      async reserveCoupon() { reserveCalls += 1; return { status: 'succeeded', items: [] }; },
      async sendCoupon() { return { status: 'succeeded' }; },
      async commitCoupon() { return { status: 'succeeded' }; },
      async releaseCoupon() { return { status: 'succeeded' }; },
      async confirmShipment() { return { status: 'succeeded' }; },
      async repriceOrder() { return { status: 'succeeded' }; },
      async sendText() { return { status: 'succeeded' }; },
      async persistReviewFact() { return { status: 'succeeded' }; },
      async readOrder(input) {
        return {
          orderNo: input.orderNo,
          accountId: input.accountId,
          productId: input.productId,
          buyerId: '777888999',
          buyerName: '骗卡密惯犯',
          itemId: input.itemId ?? 'item-1',
          itemTitle: input.itemTitle ?? product.title,
          amountMinor: product.priceMinor ?? 390000,
          paymentStatus: 'paid',
          orderStatus: 'open',
          deliveryStatus: 'pending',
          afterSalesStatus: 'none',
          source: 'local',
          updatedAt: new Date().toISOString(),
        };
      },
      async markManualReview() { return { status: 'succeeded' }; },
    };

    const trigger = new ProductAutomationTrigger(
      runtime.store,
      new ProductAutomationService(runtime.store),
      new AutomationWorkflowService(fakeExecution as AutomationExecutionPort, new PersistentAutomationExecutionLedger(runtime.store)),
      fakeExecution,
      undefined,
      { executionMode: 'live', liveConfirmed: true, buyerAllowlist: [] },
      async ({ adminId: aId, accountId: accId, buyerRef, orderNo, itemTitle, trigger: kind }) => {
        const matched = await runtime.opsRiskPricing.resolveBuyerRisk(aId, accId, buyerRef);
        if (!matched) return { decision: 'allow' };
        if (matched.riskLevel === 'blacklist' && matched.blockAutoDelivery) {
          await runtime.opsRiskPricing.recordBuyerRiskHitAndNotify({
            adminId: aId,
            accountId: accId,
            entry: matched,
            stage: 'auto_delivery',
            refId: orderNo,
            itemTitle,
            actionTaken: `阻断 ${kind}`,
          });
          return { decision: 'block', reason: 'BUYER_BLACKLISTED' };
        }
        return { decision: 'allow' };
      },
    );

    const batchRes = await trigger.onOrderRefresh({
      adminId,
      accountId: account.id,
      requestId: 'req-pay',
      traceId: 'trc-pay',
      items: [{
        id: 'order-1',
        orderNo: 'ORD-BLACKLIST-001',
        accountId: account.id,
        buyerId: '777888999',
        buyerName: '骗卡密惯犯',
        itemId: 'item-1',
        itemTitle: product.title,
        amountMinor: 390000,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'coupon_only',
        productId: product.id,
        source: 'local',
        configVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }],
    });
    const res = batchRes.results[0]!;

    assert.equal(res.status, 'blocked');
    assert.equal(res.reason, 'BUYER_BLACKLISTED');
    assert.equal(reserveCalls, 0, 'blacklisted buyer must never reserve or consume coupons');

    // Verify hit counter incremented and notification queued in Hermes inbox
    const updatedRisk = (await runtime.opsRiskPricing.listBuyerRisk(adminId)).find((e) => e.id === riskEntry.id);
    assert.equal(updatedRisk?.hitCount, 1);
    const inbox = await runtime.notifications.pollInbox(adminId, { limit: 10 });
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]!.eventType, 'buyer.risk_blocked');
    assert.equal(inbox[0]!.severity, 'critical');
  } finally {
    await runtime.close();
  }
});

test('VS-5: AutoReplyService enforces buyer blacklist handoff, pricing context injection, and hard price floor guard', async () => {
  const runtime = createApp(createTestConfig());
  try {
    const { adminId, account, product } = await seedAdminAndAccount(runtime);
    await runtime.notifications.createChannel({
      adminId,
      name: 'Hermes AutoReply Risk',
      kind: 'hermes_inbox',
      enabled: true,
      eventTypes: ['buyer.risk_blocked', 'auto_reply.price_floor_blocked'],
      config: {},
      requestId: 'req-ch',
      traceId: 'trc-ch',
    });

    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: product.id,
      goodsKind: 'physical',
      firstOfferFloorMinor: 370000,
      hardFloorMinor: 350000,
      freeShippingFloorMinor: 360000,
      negotiationNotes: '不接屠龙刀，顺丰到付',
      requestId: 'req-price',
      traceId: 'trc-price',
    });

    // 1. Blacklisted buyer -> immediate handoff before LLM generator is ever invoked
    await runtime.opsRiskPricing.upsertBuyerRisk({
      adminId,
      buyerRef: '555666777',
      buyerNickname: '黑名单买家',
      riskLevel: 'blacklist',
      forceHandoff: true,
      reason: '多次恶意骚扰',
      requestId: 'req-bl',
      traceId: 'trc-bl',
    });

    let generatorCalls = 0;
    let lastRenderedDoc = '';
    let nextReply = '行吧，3200给你，直接拍';
    const fakeGenerator: AutoReplyGenerator = {
      async generate({ context, classification }) {
        generatorCalls += 1;
        lastRenderedDoc = formatAutoReplyContextDocument(context, classification, {
          maxHistory: 10,
          maxFieldLength: 500,
          maxOrders: 5,
        });
        return nextReply;
      },
    };
    const sender = new NoopAutoReplySender();
    const autoReply = new AutoReplyService(runtime.store, runtime.messages, async () => 'audit-1', {
      enabled: true,
      sendMode: 'simulate',
      generator: fakeGenerator,
      sender,
      opsRiskPricing: runtime.opsRiskPricing,
    });

    const blConv = await runtime.store.createConversation({
      adminId,
      accountId: account.id,
      externalConversationRef: 'conv-bl-1',
      buyerRef: '555666777@goofish',
      buyerDisplayName: '黑名单买家',
      itemRef: product.id,
      itemTitle: product.title,
      tradeRole: 'seller',
      tradeRoleSource: 'item_detail',
    });
    const blMsg = await runtime.messages.createMessage({
      adminId,
      conversationId: blConv.id,
      direction: 'inbound',
      senderRole: 'buyer',
      bodyType: 'text',
      bodyText: '在吗，多少钱出？',
      requestId: 'req-msg-bl',
      traceId: 'trc-msg-bl',
    });
    const blResult = await autoReply.processInbound({
      adminId,
      conversationId: blConv.id,
      inboundMessageId: blMsg.message.messageId,
      requestId: 'req-ar-bl',
      traceId: 'trc-ar-bl',
    });
    assert.equal(blResult.run.decision, 'handoff');
    assert.equal(blResult.run.failureCode, 'BUYER_RISK_BLOCKED');
    assert.equal(generatorCalls, 0, 'blacklisted buyer must not invoke LLM');
    assert.equal(sender.calls.length, 0);

    // 2. Normal buyer -> pricing context injected; LLM violates hard floor -> BLOCKED & notified!
    const okConv = await runtime.store.createConversation({
      adminId,
      accountId: account.id,
      externalConversationRef: 'conv-ok-1',
      buyerRef: '111222333',
      buyerDisplayName: '正常买家',
      itemRef: product.id,
      itemTitle: product.title,
      tradeRole: 'seller',
      tradeRoleSource: 'item_detail',
    });
    const msg1 = await runtime.messages.createMessage({
      adminId,
      conversationId: okConv.id,
      direction: 'inbound',
      senderRole: 'buyer',
      bodyType: 'text',
      bodyText: '3200能出吗？',
      requestId: 'req-msg-ok-1',
      traceId: 'trc-msg-ok-1',
    });
    const violatedResult = await autoReply.processInbound({
      adminId,
      conversationId: okConv.id,
      inboundMessageId: msg1.message.messageId,
      requestId: 'req-ar-1',
      traceId: 'trc-ar-1',
    });
    assert.equal(generatorCalls, 1);
    assert.match(lastRenderedDoc, /绝对底价红线：3500\.00元/);
    assert.match(lastRenderedDoc, /首轮可让价：3700\.00元/);
    assert.equal(violatedResult.run.decision, 'handoff');
    assert.equal(violatedResult.run.failureCode, 'PRICE_FLOOR_VIOLATION');
    assert.equal(sender.calls.length, 0, 'below-floor reply must never be sent');

    // 3. Compliant reply above hard floor -> ALLOWED & sent!
    nextReply = '不好意思3200出不了，最低3600包邮给你';
    const msg2 = await runtime.messages.createMessage({
      adminId,
      conversationId: okConv.id,
      direction: 'inbound',
      senderRole: 'buyer',
      bodyType: 'text',
      bodyText: '那最低多少？',
      requestId: 'req-msg-ok-2',
      traceId: 'trc-msg-ok-2',
    });
    const okResult = await autoReply.processInbound({
      adminId,
      conversationId: okConv.id,
      inboundMessageId: msg2.message.messageId,
      requestId: 'req-ar-2',
      traceId: 'trc-ar-2',
    });
    assert.equal(okResult.run.decision, 'replied');
    assert.equal(sender.calls.length, 1);

    const inbox = await runtime.notifications.pollInbox(adminId, { limit: 10 });
    assert.ok(inbox.some((d) => d.eventType === 'buyer.risk_blocked'));
    assert.ok(inbox.some((d) => d.eventType === 'auto_reply.price_floor_blocked'));
  } finally {
    await runtime.close();
  }
});

test('VS-5 HTTP API & MCP Streamable HTTP: buyer risk CRUD, pricing policy validation, scope & confirmed guards', async () => {
  const runtime = createApp(createTestConfig());
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const { adminId, product } = await seedAdminAndAccount(runtime);
    const fullKey = await runtime.apiKeys.create({
      adminId,
      name: 'ops-full',
      scopes: ['ops:read', 'ops:write', 'products:read', 'products:write'],
      requestId: 'req-k1',
      traceId: 'trc-k1',
    });
    const readOnlyKey = await runtime.apiKeys.create({
      adminId,
      name: 'ops-ro',
      scopes: ['ops:read'],
      requestId: 'req-k2',
      traceId: 'trc-k2',
    });

    // Scope guard: read-only key cannot write buyer risk
    const forbiddenWrite = await fetch(`${baseUrl}/api/v1/ops/buyer-risk`, {
      method: 'POST',
      headers: { authorization: `Bearer ${readOnlyKey.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ buyerRef: '999', riskLevel: 'blacklist', reason: 'test' }),
    });
    assert.equal(forbiddenWrite.status, 403);

    // Pricing policy validation: hardFloor > firstOfferFloor rejected 422
    const invalidPricing = await fetch(`${baseUrl}/api/v1/products/${product.id}/pricing-policy`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${fullKey.secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ goodsKind: 'physical', firstOfferFloorMinor: 300000, hardFloorMinor: 350000 }),
    });
    assert.equal(invalidPricing.status, 422);

    // MCP Streamable HTTP test
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${fullKey.secret}` } },
    });
    const client = new Client({ name: 'vs5-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      assert.ok(tools.some((t) => t.name === 'ops_list_buyer_risk'));
      assert.ok(tools.some((t) => t.name === 'ops_upsert_buyer_risk'));
      assert.ok(tools.some((t) => t.name === 'ops_set_product_pricing'));

      // confirmed=false must fail closed
      const unconfirmed = await client.callTool({
        name: 'ops_upsert_buyer_risk',
        arguments: { buyerRef: '888111', riskLevel: 'blacklist', reason: 'test', confirmed: false },
      });
      assert.equal(unconfirmed.isError, true);
      assert.match(JSON.stringify(unconfirmed), /CONFIRMATION_REQUIRED/);

      // confirmed=true persists cleanly
      const upserted = await client.callTool({
        name: 'ops_upsert_buyer_risk',
        arguments: { buyerRef: '888111@goofish', buyerNickname: '坏买家', riskLevel: 'blacklist', reason: '恶意退款', confirmed: true },
      });
      assert.ok(!upserted.isError);
      const parsedUpsert = JSON.parse((upserted.content as Array<{ text: string }>)[0]!.text);
      assert.equal(parsedUpsert.entry.buyerRef, '888111');

      const setPricing = await client.callTool({
        name: 'ops_set_product_pricing',
        arguments: {
          productId: product.id,
          goodsKind: 'virtual',
          firstOfferFloorYuan: 98,
          hardFloorYuan: 90,
          confirmed: true,
        },
      });
      assert.ok(!setPricing.isError);
      const parsedPricing = JSON.parse((setPricing.content as Array<{ text: string }>)[0]!.text);
      assert.equal(parsedPricing.policy.goodsKind, 'virtual');
      assert.equal(parsedPricing.policy.hardFloorMinor, 9000);
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    await runtime.close();
  }
});
