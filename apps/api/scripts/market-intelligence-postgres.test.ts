import assert from 'node:assert/strict';
import test from 'node:test';
import { PostgresMarketRepository } from '../src/market-postgres.js';
import { encryptAccountProxyUrl } from '../src/market-proxy.js';
import { hashPassword } from '../src/security.js';
import { PostgresStore } from '../src/store-postgres.js';

const DATABASE_URL = process.env.DATABASE_URL;

test('PostgreSQL migrations 080/081: market watch rules, encrypted account proxy, differential snapshots, SQL percentile_cont benchmarks, deal dedupe, inquire logs, and account hard-delete detachment', { skip: !DATABASE_URL }, async () => {
  const store = new PostgresStore(DATABASE_URL!);
  const marketRepo = new PostgresMarketRepository(store.pool);

  try {
    const email = `pg-vs3-${Date.now()}@example.com`;
    const admin = await store.createAdmin({ email, passwordHash: await hashPassword('Password123!'), displayName: 'PG行情测试员' });
    const account = await store.createAccount({ adminId: admin.id, platform: 'xianyu', sellerRef: `pg_mkt_${Date.now()}`, displayName: 'PG巡检账号' });

    // 1. Account policy defaults, scan enable, and encrypted proxy round-trip
    const initialPolicy = await marketRepo.getAccountPolicy(account.id);
    assert.equal(initialPolicy.allowMarketScan, false);
    assert.equal(initialPolicy.hasProxy, false);
    const proxyCipher = encryptAccountProxyUrl('http://u:SecretPgProxy@203.0.113.20:8080', 'pg-test-enc-key');
    const enabledPolicy = await marketRepo.updateAccountPolicy(account.id, {
      allowMarketScan: true,
      proxyUrlCiphertext: proxyCipher,
      proxyMasked: 'http://***@203.0.113.20:8080',
    });
    assert.equal(enabledPolicy.allowMarketScan, true);
    assert.equal(enabledPolicy.hasProxy, true);
    assert.equal(enabledPolicy.proxyMasked, 'http://***@203.0.113.20:8080');
    assert.equal(await marketRepo.getAccountProxyCiphertext(account.id), proxyCipher);

    // 2. Create watch rule
    const rule = await marketRepo.createRule({
      adminId: admin.id,
      monitorAccountId: account.id,
      name: 'PG Mac mini M4',
      ruleType: 'keyword_search',
      enabled: true,
      queryKeyword: 'Mac mini M4',
      excludeKeywords: ['定金', '空盒'],
      minPriceMinor: 150000,
      maxPriceMinor: 330000,
      discountThresholdPct: 15,
      freeShippingOnly: false,
      personalSellerOnly: true,
      pollIntervalSeconds: 420,
      nightSlowdownEnabled: true,
      aiFilterEnabled: true,
      aiMinScore: 70,
      actionMode: 'notify_only',
      inquireMaxPerDay: 0,
      nextRunAt: new Date(Date.now() - 10_000).toISOString(),
    });

    const due = await marketRepo.listDueRules(10);
    assert.ok(due.some((r) => r.id === rule.id));

    // 3. Observe items & differential snapshots (unchanged price writes 0 extra snapshots; price drop writes 1)
    const now = new Date();
    const obs1 = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-1',
      title: 'Mac mini M4 16+256',
      imageUrls: ['https://img.example.com/1.jpg'],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-1',
      currentPriceMinor: 300000,
      status: 'active',
      ruleId: rule.id,
      observedAt: new Date(now.getTime() - 3600_000).toISOString(),
    });
    assert.equal(obs1.snapshotWritten, true);
    assert.equal(obs1.changeKind, 'initial');

    const obs1Same = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-1',
      title: 'Mac mini M4 16+256',
      imageUrls: ['https://img.example.com/1.jpg'],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-1',
      currentPriceMinor: 300000,
      status: 'active',
      ruleId: rule.id,
      observedAt: new Date(now.getTime() - 1800_000).toISOString(),
    });
    assert.equal(obs1Same.snapshotWritten, false);
    assert.equal(obs1Same.changeKind, undefined);

    const obs1Drop = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-1',
      title: 'Mac mini M4 16+256',
      imageUrls: ['https://img.example.com/1.jpg'],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-1',
      currentPriceMinor: 280000,
      status: 'active',
      ruleId: rule.id,
      observedAt: now.toISOString(),
    });
    assert.equal(obs1Drop.snapshotWritten, true);
    assert.equal(obs1Drop.changeKind, 'price_drop');
    assert.equal(obs1Drop.item.lowestPriceMinor, 280000);
    assert.equal(obs1Drop.item.highestPriceMinor, 300000);
    assert.equal(obs1Drop.item.priceChangeCount, 1);

    // Additional items for percentile_cont benchmark calculation + 1 rejected fake-low-price item
    const obs2 = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-2',
      title: 'Mac mini M4 行情价 A',
      imageUrls: [],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-2',
      currentPriceMinor: 360000,
      status: 'active',
      ruleId: rule.id,
      observedAt: now.toISOString(),
    });
    const obs3 = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-3',
      title: 'Mac mini M4 行情价 B',
      imageUrls: [],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-3',
      currentPriceMinor: 400000,
      status: 'active',
      ruleId: rule.id,
      observedAt: now.toISOString(),
    });
    const obsFake = await marketRepo.upsertObservedItem({
      adminId: admin.id,
      externalItemId: 'pg-item-fake',
      title: 'Mac mini M4 伪低价定金',
      imageUrls: [],
      itemUrl: 'https://www.goofish.com/item?id=pg-item-fake',
      currentPriceMinor: 10000,
      status: 'active',
      ruleId: rule.id,
      observedAt: now.toISOString(),
    });

    // 4. Create deal events & verify unique dedupe index
    const rejectedDeal = await marketRepo.createDealEvent({
      adminId: admin.id,
      ruleId: rule.id,
      marketItemId: obsFake.item.id,
      eventKind: 'new_low_price',
      priceMinor: 10000,
      dedupeSignature: 'new_low_price:10000',
      aiStatus: 'rejected',
      aiScore: 5,
      aiRiskFlags: ['定金'],
      aiSummary: '定金占位',
      actionStatus: 'filtered_out',
    });
    assert.equal(rejectedDeal.deduplicated, false);
    // Duplicate same (rule_id, market_item_id, dedupe_signature) must return deduplicated=true
    const duplicateDeal = await marketRepo.createDealEvent({
      adminId: admin.id,
      ruleId: rule.id,
      marketItemId: obsFake.item.id,
      eventKind: 'new_low_price',
      priceMinor: 10000,
      dedupeSignature: 'new_low_price:10000',
      aiStatus: 'rejected',
      aiRiskFlags: [],
      actionStatus: 'filtered_out',
    });
    assert.equal(duplicateDeal.deduplicated, true);
    assert.equal(duplicateDeal.deal.id, rejectedDeal.deal.id);

    // 5. Recompute 7d & 30d benchmarks via PG percentile_cont; rejected fake item (10000) must be excluded!
    // Remaining active prices: [280000, 360000, 400000] -> median must be 360000
    const benchmarks = await marketRepo.recomputeBenchmarks(admin.id, rule.id, now.toISOString());
    const bm7 = benchmarks.find((b) => b.windowDays === 7);
    assert.ok(bm7);
    assert.equal(bm7.sampleCount, 3);
    assert.equal(bm7.activeMedianMinor, 360000);
    assert.ok(obs2.item.id && obs3.item.id);

    // 6. Record buyer inquire log & verify 24h seller cooldown + rule daily quota queries
    const inquireLog = await marketRepo.createInquireLog({
      adminId: admin.id,
      accountId: account.id,
      ruleId: rule.id,
      dealEventId: rejectedDeal.deal.id,
      marketItemId: obs1.item.id,
      externalItemId: 'pg-item-1',
      sellerRef: 'pg-seller-99',
      triggerSource: 'auto_l2',
      messageText: '你好，请问还在吗？',
      status: 'sent',
    });
    assert.equal(inquireLog.status, 'sent');
    const sellerCnt = await marketRepo.countSentInquiriesSince({
      adminId: admin.id,
      sellerRef: 'pg-seller-99',
      sinceIso: new Date(Date.now() - 86_400_000).toISOString(),
    });
    assert.equal(sellerCnt, 1);
    const ruleCnt = await marketRepo.countSentInquiriesSince({
      adminId: admin.id,
      ruleId: rule.id,
      sinceIso: new Date(Date.now() - 86_400_000).toISOString(),
    });
    assert.equal(ruleCnt, 1);

    // 7. Hard-deleting the Xianyu account must detach market.watch_rules and market.inquire_logs cleanly while preserving historical data
    const deleted = await store.deleteAccount(admin.id, account.id);
    assert.ok(deleted);

    const detachedRule = await marketRepo.getRule(admin.id, rule.id);
    assert.ok(detachedRule);
    assert.equal(detachedRule.monitorAccountId, undefined);
    assert.equal(detachedRule.enabled, false);
    assert.equal(detachedRule.lastStatus, 'account_removed');

    const preservedLogs = await marketRepo.listInquireLogs(admin.id, { limit: 10 });
    assert.equal(preservedLogs.length, 1);
    assert.equal(preservedLogs[0]!.accountId, undefined);

    const preservedHistory = await marketRepo.listPriceHistory(admin.id, obs1.item.id, 50);
    assert.equal(preservedHistory.length, 2);
  } finally {
    await store.close();
  }
});
