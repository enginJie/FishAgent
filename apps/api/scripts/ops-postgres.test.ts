import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { PostgresOpsRepository } from '../src/ops-postgres.js';
import { PostgresOpsDigestRepository } from '../src/ops-digest-postgres.js';
import { PostgresOpsLedgerRepository } from '../src/ops-ledger-postgres.js';
import { PostgresOpsGrowthRepository } from '../src/ops-growth-postgres.js';
import { purgeAccountRows } from '../src/account-purge-postgres.js';

const databaseUrl = process.env.DATABASE_URL;

test('VS-5~VS-8 PostgreSQL 17: all ops.* tables (082-085) CRUD, precedence, constraints & account hard purge', { skip: !databaseUrl }, async () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try {
    const adminRes = await pool.query(
      `INSERT INTO auth.admins (email, password_hash, display_name, role, status)
       VALUES ($1, 'hash', 'PG Ops Admin', 'admin', 'active')
       RETURNING id`,
      [`pg-ops-${Date.now()}@example.com`],
    );
    const adminId = String(adminRes.rows[0].id);

    const accRes = await pool.query(
      `INSERT INTO accounts.accounts (platform, display_name, seller_ref, status)
       VALUES ('xianyu', 'PG Ops Account', $1, 'connected')
       RETURNING id`,
      [`seller-${Date.now()}`],
    );
    const accountId = String(accRes.rows[0].id);

    const prodRes = await pool.query(
      `INSERT INTO products.products (account_id, title, price_minor, status)
       VALUES ($1::uuid, 'PG Test Item', 29900, 'published')
       RETURNING id`,
      [accountId],
    );
    const productId = String(prodRes.rows[0].id);

    const batchRes = await pool.query(
      `INSERT INTO coupons.coupon_batches (account_id, label, purpose, total_count, status)
       VALUES ($1::uuid, 'PG Card Pool', 'text', 10, 'active')
       RETURNING id`,
      [accountId],
    );
    const batchId = String(batchRes.rows[0].id);

    const orderRes = await pool.query(
      `INSERT INTO orders.orders (order_no, account_id, buyer_id, buyer_name, item_id, item_title, amount_minor, payment_status, order_status, delivery_status, after_sales_status, delivery_type, product_id)
       VALUES ($1, $2::uuid, '20001234', 'PG Buyer', 'ext-1', 'PG Test Item', 29900, 'paid', 'completed', 'delivered', 'none', 'manual', $3)
       RETURNING id`,
      [`ORD-PG-${Date.now()}`, accountId, productId],
    );
    const orderId = String(orderRes.rows[0].id);

    const opsRepo = new PostgresOpsRepository(pool);
    const digestRepo = new PostgresOpsDigestRepository(pool);
    const ledgerRepo = new PostgresOpsLedgerRepository(pool);
    const growthRepo = new PostgresOpsGrowthRepository(pool);

    // VS-5: buyer risk precedence + pricing policy
    const globalEntry = await opsRepo.upsertBuyerRiskEntry({
      adminId,
      buyerRef: '20001234',
      buyerNickname: 'GlobalRisk',
      riskLevel: 'greylist',
      blockAutoDelivery: true,
      forceHandoff: false,
      reason: '全局灰名单',
      tags: ['压价'],
      source: 'manual',
    });
    const accountEntry = await opsRepo.upsertBuyerRiskEntry({
      adminId,
      accountId,
      buyerRef: '20001234',
      buyerNickname: 'AccountRisk',
      riskLevel: 'blacklist',
      blockAutoDelivery: true,
      forceHandoff: true,
      reason: '单号黑名单覆盖',
      tags: ['恶意退款'],
      source: 'manual',
    });
    const matched = await opsRepo.findBuyerRiskMatch(adminId, accountId, '20001234');
    assert.equal(matched?.id, accountEntry.id);
    await opsRepo.recordBuyerRiskHit(adminId, accountEntry.id);
    assert.equal((await opsRepo.getBuyerRiskEntryById(adminId, accountEntry.id))?.hitCount, 1);

    const policy = await opsRepo.upsertProductPricingPolicy({
      productId,
      adminId,
      accountId,
      goodsKind: 'physical',
      firstOfferFloorMinor: 28000,
      hardFloorMinor: 25000,
      freeShippingFloorMinor: 26000,
      agingRelaxEnabled: true,
      agingDaysThreshold: 10,
      agingExtraDiscountMinor: 1000,
      negotiationNotes: '顺丰到付',
    });
    assert.equal(policy.hardFloorMinor, 25000);

    // VS-6: digest schedule + run + coupon stock alert rule
    const schedule = await digestRepo.createSchedule({
      adminId,
      name: 'PG 每日晚报',
      enabled: true,
      cadence: 'daily',
      sendHour: 21,
      sendMinute: 30,
      timezone: 'Asia/Shanghai',
      staleDaysThreshold: 14,
      lowStockThreshold: 5,
      nextRunAt: new Date(Date.now() - 10_000).toISOString(),
    });
    assert.ok((await digestRepo.listDueSchedules(10)).some((s) => s.id === schedule.id));
    await digestRepo.upsertCouponStockAlertRule({
      batchId,
      adminId,
      accountId,
      enabled: true,
      lowStockThreshold: 5,
      lowDaysThreshold: 3,
      cooldownHours: 12,
    });
    assert.equal((await digestRepo.getCouponStockAlertRule(adminId, batchId))?.lowStockThreshold, 5);

    // VS-7: ledger settings + product cost + batch cost + order ledger entry
    const settings = await ledgerRepo.upsertSettings(adminId, { platformFeeBps: 60, defaultPhysicalShippingMinor: 1200 });
    assert.equal(settings.platformFeeBps, 60);
    await ledgerRepo.upsertProductCostProfile({
      productId,
      adminId,
      accountId,
      purchaseCostMinor: 20000,
      refurbishCostMinor: 500,
      defaultShippingCostMinor: 1200,
      quantityOnHand: 1,
    });
    await ledgerRepo.upsertCouponBatchCost({ batchId, adminId, accountId, unitCostMinor: 3500, supplierNote: 'PG 货源' });
    await ledgerRepo.upsertOrderLedgerEntry({
      orderId,
      adminId,
      accountId,
      orderNo: 'ORD-PG',
      goodsKind: 'physical',
      grossRevenueMinor: 29900,
      refundMinor: 0,
      itemCostMinor: 20500,
      shippingCostMinor: 1200,
      extraCostMinor: 0,
      platformFeeMinor: 179,
      netProfitMinor: 8021,
      costConfidence: 'exact',
      manualOverride: false,
      orderCreatedAt: new Date().toISOString(),
    });
    assert.equal((await ledgerRepo.getOrderLedgerEntry(adminId, orderId))?.netProfitMinor, 8021);

    // VS-8: growth policy + differential metrics snapshot + action job
    await growthRepo.upsertPolicy({
      accountId,
      adminId,
      allowPolish: true,
      allowPriceStepDown: false,
      executionMode: 'approval_required',
      polishWindowStart: '09:30',
      polishWindowEnd: '21:30',
      maxPolishPerDay: 15,
      maxRepricePerDay: 5,
      minActionGapSeconds: 30,
      staleDaysThreshold: 7,
      stepDownPct: 3,
      stepDownCooldownHours: 72,
    });
    const snap1 = await growthRepo.recordMetricsSnapshot({
      adminId,
      accountId,
      productId,
      priceMinor: 29900,
      browseCount: 10,
      wantCount: 1,
      status: 'published',
      capturedAt: new Date().toISOString(),
    });
    const snap2 = await growthRepo.recordMetricsSnapshot({
      adminId,
      accountId,
      productId,
      priceMinor: 29900,
      browseCount: 10,
      wantCount: 1,
      status: 'published',
      capturedAt: new Date().toISOString(),
    });
    assert.equal(snap1.changed, true);
    assert.equal(snap2.changed, false, 'unchanged metrics must not create duplicate snapshot');

    const job = await growthRepo.createActionJob({
      adminId,
      accountId,
      productId,
      actionKind: 'price_step_down',
      status: 'suggested',
      beforePriceMinor: 29900,
      targetPriceMinor: 28900,
      hardFloorMinor: 25000,
      reason: '滞销测试',
    });
    assert.equal((await growthRepo.getActionJob(adminId, job.id))?.status, 'suggested');

    // Account hard-delete cleanly purges ALL account-scoped ops.* rows while keeping global risk entry & admin schedule
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await purgeAccountRows(client, accountId);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    assert.equal(await opsRepo.getBuyerRiskEntryById(adminId, accountEntry.id), undefined);
    assert.equal(await opsRepo.getProductPricingPolicy(adminId, productId), undefined);
    assert.equal(await digestRepo.getCouponStockAlertRule(adminId, batchId), undefined);
    assert.equal(await ledgerRepo.getOrderLedgerEntry(adminId, orderId), undefined);
    assert.equal(await growthRepo.getPolicy(adminId, accountId), undefined);
    assert.equal(await growthRepo.getActionJob(adminId, job.id), undefined);
    assert.ok(await opsRepo.getBuyerRiskEntryById(adminId, globalEntry.id), 'global risk entry preserved');

    await pool.query(`DELETE FROM auth.admins WHERE id = $1::uuid`, [adminId]);
  } finally {
    await pool.end();
  }
});
