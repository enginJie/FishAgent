import assert from 'node:assert/strict';
import test from 'node:test';
import { PostgresStore } from '../src/store-postgres.js';
import { PostgresApiKeyRepository } from '../src/api-key-postgres.js';
import { PostgresNotificationRepository } from '../src/notification-postgres.js';
import { ApiKeyService } from '../src/api-key-service.js';
import { NotificationService } from '../src/notification-service.js';
import { NotificationAdapters } from '../src/notification-adapters.js';
import { hashPassword } from '../src/security.js';

const DATABASE_URL = process.env.DATABASE_URL;

test('PostgreSQL migrations 078/079: API keys, notifications SKIP LOCKED, inbox ack, and account purge compatibility', { skip: !DATABASE_URL }, async () => {
  const store = new PostgresStore(DATABASE_URL!);
  const apiKeyRepo = new PostgresApiKeyRepository(store.pool);
  const notificationRepo = new PostgresNotificationRepository(store.pool);
  const apiKeys = new ApiKeyService(apiKeyRepo, store);
  const notifications = new NotificationService(notificationRepo, store, new NotificationAdapters(), 'test-encryption-key-for-pg');

  try {
    const email = `pg-vs1-${Date.now()}@example.com`;
    const admin = await store.createAdmin({ email, passwordHash: await hashPassword('Password123!'), displayName: 'PG测试员' });
    const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `pg_seller_${Date.now()}`, displayName: 'PG店铺' });

    // 1. Create API key bound to account, authenticate, and verify persisted list
    const { apiKey, secret } = await apiKeys.create({
      adminId: admin.id,
      name: 'PG Hermes Key',
      scopes: ['accounts:read', 'notifications:read', 'notifications:write'],
      accountIds: [account.id],
      rateLimitRpm: 60,
      expiresInDays: 30,
      requestId: 'req-pg-1',
      traceId: 'trc-pg-1',
    });
    const authed = await apiKeys.authenticateBearer(secret, '127.0.0.1');
    assert.equal(authed.keyId, apiKey.id);
    assert.equal(authed.restrictedAccountIds?.has(account.id), true);

    // 2. Create wecom_app + hermes_inbox channels scoped to account
    const wecomChannel = await notifications.createChannel({
      adminId: admin.id,
      name: 'PG 微工作台',
      kind: 'wecom_app',
      config: { corpId: 'wwpg123', agentId: 1000008, toUser: '@all', msgType: 'news' },
      secret: 'pg-wecom-secret',
      eventTypes: ['market.deal_found', 'account.risk'],
      accountIds: [account.id],
      requestId: 'req-pg-2',
      traceId: 'trc-pg-2',
    });
    const inboxChannel = await notifications.createChannel({
      adminId: admin.id,
      name: 'PG Hermes Inbox',
      kind: 'hermes_inbox',
      config: { label: 'Hermes' },
      eventTypes: ['market.deal_found'],
      accountIds: [account.id],
      requestId: 'req-pg-3',
      traceId: 'trc-pg-3',
    });

    // 3. Enqueue + dedupe + SKIP LOCKED claim (only wecom_app claimed, not hermes_inbox)
    const first = await notifications.publishEvent({
      adminId: admin.id,
      accountId: account.id,
      eventType: 'market.deal_found',
      severity: 'high',
      dedupeKey: `pg:deal:${Date.now()}`,
      title: '【PG捡漏】测试低价商品',
      bodyMarkdown: '详情说明',
      payload: { itemId: '123456' },
    });
    assert.equal(first.enqueued, 2);

    const claimed = await notificationRepo.claimDueDeliveries(10);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]!.channel.id, wecomChannel.id);
    assert.equal(claimed[0]!.delivery.status, 'processing');
    await notificationRepo.markDeliverySent(claimed[0]!.delivery.id, 'pg-msgid-1');

    // 4. Hermes inbox poll & ack
    const polled = await notifications.pollInbox(admin.id, { channelId: inboxChannel.id });
    assert.equal(polled.length, 1);
    const acked = await notifications.ackInbox(admin.id, [polled[0]!.id]);
    assert.equal(acked, 1);
    assert.equal((await notifications.pollInbox(admin.id, { channelId: inboxChannel.id })).length, 0);

    // 5. Hard-deleting the account removes references from auth.api_keys & notifications.channels without failing FK
    const deleted = await store.deleteAccount(admin.id, account.id);
    assert.ok(deleted);

    const updatedKey = await apiKeyRepo.getById(admin.id, apiKey.id);
    assert.deepEqual(updatedKey?.accountIds, []);
    const updatedChannel = await notificationRepo.getChannel(admin.id, wecomChannel.id);
    assert.deepEqual(updatedChannel?.accountIds, []);
  } finally {
    await store.close();
  }
});

test('PostgreSQL safe local product draft deletion cleans RESTRICT FKs and rejects published/order-linked items', { skip: !DATABASE_URL }, async () => {
  const store = new PostgresStore(DATABASE_URL!);
  try {
    const email = `pg-draft-del-${Date.now()}@example.com`;
    const admin = await store.createAdmin({ email, passwordHash: await hashPassword('Password123!'), displayName: 'PG草稿测试' });
    const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `pg_draft_${Date.now()}`, displayName: 'PG草稿店' });

    // 1. Local draft with RESTRICT children (coupon binding + automation config) + CASCADE children (pricing + cost)
    const draft = await store.createProduct({ adminId: admin.id, accountId: account.id, title: 'PG待删草稿', priceMinor: 3900, status: 'draft' });
    const batch = await store.createCouponBatch({ adminId: admin.id, accountId: account.id, label: 'PG卡券', purpose: 'data' });
    await store.bindCouponBatch({ adminId: admin.id, batchId: batch.id, productId: draft.id });
    await store.updateProductAutomation({
      adminId: admin.id,
      productId: draft.id,
      expectedConfigVersion: 1,
      config: {
        paidAutoDelivery: { enabled: false, couponBatchIds: [], autoConfirm: true, maxAttempts: 3, retryBackoffSeconds: 30 },
        unpaidAutoReprice: { enabled: false, mode: 'fixed', targetPriceMinor: 0, maxAttempts: 3, retryBackoffSeconds: 30 },
        reviewGift: { enabled: false, couponBatchIds: [], maxAttempts: 3, retryBackoffSeconds: 30 },
        reviewReminder: { enabled: true, firstDelayMinutes: 60, repeatIntervalMinutes: 60, maxReminders: 1, message: '好评' },
      },
      configDigest: 'digest-pg-test',
    });
    await store.pool.query(
      'insert into ops.product_pricing_policies (product_id, admin_id, account_id, goods_kind) values ($1,$2,$3,$4)',
      [draft.id, admin.id, account.id, 'physical'],
    );
    await store.pool.query(
      'insert into ops.product_cost_profiles (product_id, admin_id, account_id, purchase_cost_minor) values ($1,$2,$3,$4)',
      [draft.id, admin.id, account.id, 2500],
    );

    const deleted = await store.deleteLocalProductDraft({ adminId: admin.id, productId: draft.id });
    assert.equal(deleted?.id, draft.id);
    assert.equal(await store.getProduct(admin.id, draft.id), undefined);

    // 2. Published product rejected
    const published = await store.createProduct({ adminId: admin.id, accountId: account.id, externalProductRef: `ext_${Date.now()}`, title: 'PG已上架', priceMinor: 5000, status: 'published' });
    await assert.rejects(() => store.deleteLocalProductDraft({ adminId: admin.id, productId: published.id }), /PRODUCT_DELETE_NOT_ALLOWED/);

    // 3. Draft linked to an order rejected
    const linkedDraft = await store.createProduct({ adminId: admin.id, accountId: account.id, title: 'PG带单草稿', priceMinor: 4000, status: 'draft' });
    await store.createOrder({
      adminId: admin.id,
      order: {
        orderNo: `PG-ORD-${Date.now()}`,
        accountId: account.id,
        buyerId: 'buyer_pg_1',
        buyerName: 'PG测试买家',
        itemId: 'local_pg_item',
        itemTitle: 'PG带单草稿',
        productId: linkedDraft.id,
        amountMinor: 4000,
        paymentStatus: 'paid',
        orderStatus: 'open',
        deliveryStatus: 'pending',
        afterSalesStatus: 'none',
        deliveryType: 'manual',
      },
    });
    await assert.rejects(() => store.deleteLocalProductDraft({ adminId: admin.id, productId: linkedDraft.id }), /PRODUCT_HAS_ORDERS/);

    // 4. Non-UUID productId / notificationId must cleanly return undefined (never PostgreSQL 22P02 500)
    assert.equal(await store.getProduct(admin.id, 'not-a-uuid'), undefined);
    assert.equal(await store.deleteLocalProductDraft({ adminId: admin.id, productId: 'not-a-uuid' }), undefined);
    assert.equal(await store.getRiskNotification(admin.id, 'not-a-uuid'), undefined);

    // Clean up test account completely
    assert.ok(await store.deleteAccount(admin.id, account.id));
  } finally {
    await store.close();
  }
});
