import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { PostgresOpsRepository } from '../src/ops-postgres.js';
import { purgeAccountRows } from '../src/account-purge-postgres.js';

const databaseUrl = process.env.DATABASE_URL;

test('VS-5 PostgreSQL 17: ops.buyer_risk_entries & ops.product_pricing_policies CRUD, precedence, and account purge', { skip: !databaseUrl }, async () => {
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
      `INSERT INTO accounts.accounts (display_name, seller_ref, status)
       VALUES ('PG Ops Account', $1, 'connected')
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

    const repo = new PostgresOpsRepository(pool);

    // Global vs account-specific precedence
    const globalEntry = await repo.upsertBuyerRiskEntry({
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
    const accountEntry = await repo.upsertBuyerRiskEntry({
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

    const matched = await repo.findBuyerRiskMatch(adminId, accountId, '20001234');
    assert.equal(matched?.id, accountEntry.id);
    assert.equal(matched?.riskLevel, 'blacklist');

    await repo.recordBuyerRiskHit(adminId, accountEntry.id);
    const reloaded = await repo.getBuyerRiskEntryById(adminId, accountEntry.id);
    assert.equal(reloaded?.hitCount, 1);
    assert.ok(reloaded?.lastHitAt);

    // Pricing policy upsert & read
    const policy = await repo.upsertProductPricingPolicy({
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
    assert.equal(policy.goodsKind, 'physical');

    // Account hard-delete cleanly purges account-scoped ops rows while keeping global risk entry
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

    assert.equal(await repo.getBuyerRiskEntryById(adminId, accountEntry.id), undefined);
    assert.equal(await repo.getProductPricingPolicy(adminId, productId), undefined);
    assert.ok(await repo.getBuyerRiskEntryById(adminId, globalEntry.id), 'global risk entry should remain after single account purge');

    // Cleanup admin (cascades remaining globalEntry)
    await pool.query(`DELETE FROM auth.admins WHERE id = $1::uuid`, [adminId]);
  } finally {
    await pool.end();
  }
});
