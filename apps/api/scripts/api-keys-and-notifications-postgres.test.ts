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
