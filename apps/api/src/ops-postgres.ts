import type { Pool } from 'pg';
import type {
  BuyerRiskEntryRecord,
  BuyerRiskLevel,
  BuyerRiskSource,
  GoodsKind,
  ProductPricingPolicyRecord,
} from './ops-domain.js';
import type {
  ListBuyerRiskFilter,
  OpsRepository,
  UpdateBuyerRiskInput,
  UpsertBuyerRiskInput,
  UpsertProductPricingPolicyInput,
} from './ops-repository.js';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function optionalIso(value: unknown): string | undefined {
  return value ? iso(value) : undefined;
}

function optionalInt(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function mapBuyerRiskRow(row: Record<string, unknown>): BuyerRiskEntryRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    accountId: typeof row.account_id === 'string' ? row.account_id : undefined,
    buyerRef: String(row.buyer_ref),
    buyerNickname: typeof row.buyer_nickname === 'string' ? row.buyer_nickname : undefined,
    riskLevel: String(row.risk_level) as BuyerRiskLevel,
    blockAutoDelivery: Boolean(row.block_auto_delivery),
    forceHandoff: Boolean(row.force_handoff),
    reason: String(row.reason),
    tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
    source: String(row.source) as BuyerRiskSource,
    hitCount: Number(row.hit_count ?? 0),
    lastHitAt: optionalIso(row.last_hit_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapPricingPolicyRow(row: Record<string, unknown>): ProductPricingPolicyRecord {
  return {
    productId: String(row.product_id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    goodsKind: String(row.goods_kind) as GoodsKind,
    firstOfferFloorMinor: optionalInt(row.first_offer_floor_minor),
    hardFloorMinor: optionalInt(row.hard_floor_minor),
    freeShippingFloorMinor: optionalInt(row.free_shipping_floor_minor),
    agingRelaxEnabled: Boolean(row.aging_relax_enabled),
    agingDaysThreshold: Number(row.aging_days_threshold ?? 14),
    agingExtraDiscountMinor: Number(row.aging_extra_discount_minor ?? 0),
    linkedMarketRuleId: typeof row.linked_market_rule_id === 'string' ? row.linked_market_rule_id : undefined,
    negotiationNotes: typeof row.negotiation_notes === 'string' ? row.negotiation_notes : undefined,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresOpsRepository implements OpsRepository {
  constructor(private readonly pool: Pool) {}

  async listBuyerRiskEntries(adminId: string, filter: ListBuyerRiskFilter = {}): Promise<BuyerRiskEntryRecord[]> {
    const clauses = ['admin_id = $1'];
    const params: unknown[] = [adminId];
    if (filter.accountId) {
      params.push(filter.accountId);
      clauses.push(`(account_id IS NULL OR account_id = $${params.length}::uuid)`);
    }
    if (filter.riskLevel) {
      params.push(filter.riskLevel);
      clauses.push(`risk_level = $${params.length}`);
    }
    if (filter.q?.trim()) {
      params.push(`%${filter.q.trim()}%`);
      const idx = params.length;
      clauses.push(`(buyer_ref ILIKE $${idx} OR COALESCE(buyer_nickname, '') ILIKE $${idx} OR reason ILIKE $${idx} OR array_to_string(tags, ' ') ILIKE $${idx})`);
    }
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    params.push(limit);
    const result = await this.pool.query(
      `SELECT * FROM ops.buyer_risk_entries
       WHERE ${clauses.join(' AND ')}
       ORDER BY updated_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return result.rows.map(mapBuyerRiskRow);
  }

  async getBuyerRiskEntryById(adminId: string, id: string): Promise<BuyerRiskEntryRecord | undefined> {
    const result = await this.pool.query(
      `SELECT * FROM ops.buyer_risk_entries WHERE admin_id = $1 AND id = $2::uuid LIMIT 1`,
      [adminId, id],
    );
    return result.rows[0] ? mapBuyerRiskRow(result.rows[0]) : undefined;
  }

  async findBuyerRiskMatch(adminId: string, accountId: string, buyerRef: string): Promise<BuyerRiskEntryRecord | undefined> {
    const result = await this.pool.query(
      `SELECT * FROM ops.buyer_risk_entries
       WHERE admin_id = $1
         AND buyer_ref = $2
         AND (account_id = $3::uuid OR account_id IS NULL)
       ORDER BY CASE WHEN account_id = $3::uuid THEN 0 ELSE 1 END
       LIMIT 1`,
      [adminId, buyerRef, accountId],
    );
    return result.rows[0] ? mapBuyerRiskRow(result.rows[0]) : undefined;
  }

  async upsertBuyerRiskEntry(input: UpsertBuyerRiskInput): Promise<BuyerRiskEntryRecord> {
    const result = await this.pool.query(
      `INSERT INTO ops.buyer_risk_entries (
         admin_id, account_id, buyer_ref, buyer_nickname, risk_level,
         block_auto_delivery, force_handoff, reason, tags, source
       )
       VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9::text[], $10)
       ON CONFLICT (admin_id, COALESCE(account_id, '00000000-0000-0000-0000-000000000000'::uuid), buyer_ref)
       DO UPDATE SET
         buyer_nickname = COALESCE(EXCLUDED.buyer_nickname, ops.buyer_risk_entries.buyer_nickname),
         risk_level = EXCLUDED.risk_level,
         block_auto_delivery = EXCLUDED.block_auto_delivery,
         force_handoff = EXCLUDED.force_handoff,
         reason = EXCLUDED.reason,
         tags = EXCLUDED.tags,
         source = EXCLUDED.source,
         updated_at = now()
       RETURNING *`,
      [
        input.adminId,
        input.accountId ?? null,
        input.buyerRef,
        input.buyerNickname ?? null,
        input.riskLevel,
        input.blockAutoDelivery,
        input.forceHandoff,
        input.reason,
        input.tags,
        input.source,
      ],
    );
    return mapBuyerRiskRow(result.rows[0]);
  }

  async updateBuyerRiskEntry(adminId: string, id: string, patch: UpdateBuyerRiskInput): Promise<BuyerRiskEntryRecord | undefined> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [adminId, id];
    if (patch.buyerNickname !== undefined) {
      params.push(patch.buyerNickname);
      sets.push(`buyer_nickname = $${params.length}`);
    }
    if (patch.riskLevel !== undefined) {
      params.push(patch.riskLevel);
      sets.push(`risk_level = $${params.length}`);
    }
    if (patch.blockAutoDelivery !== undefined) {
      params.push(patch.blockAutoDelivery);
      sets.push(`block_auto_delivery = $${params.length}`);
    }
    if (patch.forceHandoff !== undefined) {
      params.push(patch.forceHandoff);
      sets.push(`force_handoff = $${params.length}`);
    }
    if (patch.reason !== undefined) {
      params.push(patch.reason);
      sets.push(`reason = $${params.length}`);
    }
    if (patch.tags !== undefined) {
      params.push(patch.tags);
      sets.push(`tags = $${params.length}::text[]`);
    }
    const result = await this.pool.query(
      `UPDATE ops.buyer_risk_entries
       SET ${sets.join(', ')}
       WHERE admin_id = $1 AND id = $2::uuid
       RETURNING *`,
      params,
    );
    return result.rows[0] ? mapBuyerRiskRow(result.rows[0]) : undefined;
  }

  async deleteBuyerRiskEntry(adminId: string, id: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM ops.buyer_risk_entries WHERE admin_id = $1 AND id = $2::uuid`,
      [adminId, id],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async recordBuyerRiskHit(adminId: string, id: string, hitAt = new Date().toISOString()): Promise<void> {
    await this.pool.query(
      `UPDATE ops.buyer_risk_entries
       SET hit_count = hit_count + 1,
           last_hit_at = $3::timestamptz,
           updated_at = now()
       WHERE admin_id = $1 AND id = $2::uuid`,
      [adminId, id, hitAt],
    );
  }

  async getProductPricingPolicy(adminId: string, productId: string): Promise<ProductPricingPolicyRecord | undefined> {
    const result = await this.pool.query(
      `SELECT * FROM ops.product_pricing_policies WHERE admin_id = $1 AND product_id = $2::uuid LIMIT 1`,
      [adminId, productId],
    );
    return result.rows[0] ? mapPricingPolicyRow(result.rows[0]) : undefined;
  }

  async listProductPricingPolicies(adminId: string, productIds?: string[]): Promise<ProductPricingPolicyRecord[]> {
    if (productIds && productIds.length === 0) return [];
    const result = productIds
      ? await this.pool.query(
          `SELECT * FROM ops.product_pricing_policies WHERE admin_id = $1 AND product_id = ANY($2::uuid[])`,
          [adminId, productIds],
        )
      : await this.pool.query(
          `SELECT * FROM ops.product_pricing_policies WHERE admin_id = $1 ORDER BY updated_at DESC`,
          [adminId],
        );
    return result.rows.map(mapPricingPolicyRow);
  }

  async upsertProductPricingPolicy(input: UpsertProductPricingPolicyInput): Promise<ProductPricingPolicyRecord> {
    const result = await this.pool.query(
      `INSERT INTO ops.product_pricing_policies (
         product_id, admin_id, account_id, goods_kind,
         first_offer_floor_minor, hard_floor_minor, free_shipping_floor_minor,
         aging_relax_enabled, aging_days_threshold, aging_extra_discount_minor,
         linked_market_rule_id, negotiation_notes
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11::uuid, $12)
       ON CONFLICT (product_id)
       DO UPDATE SET
         account_id = EXCLUDED.account_id,
         goods_kind = EXCLUDED.goods_kind,
         first_offer_floor_minor = EXCLUDED.first_offer_floor_minor,
         hard_floor_minor = EXCLUDED.hard_floor_minor,
         free_shipping_floor_minor = EXCLUDED.free_shipping_floor_minor,
         aging_relax_enabled = EXCLUDED.aging_relax_enabled,
         aging_days_threshold = EXCLUDED.aging_days_threshold,
         aging_extra_discount_minor = EXCLUDED.aging_extra_discount_minor,
         linked_market_rule_id = EXCLUDED.linked_market_rule_id,
         negotiation_notes = EXCLUDED.negotiation_notes,
         updated_at = now()
       RETURNING *`,
      [
        input.productId,
        input.adminId,
        input.accountId,
        input.goodsKind,
        input.firstOfferFloorMinor ?? null,
        input.hardFloorMinor ?? null,
        input.freeShippingFloorMinor ?? null,
        input.agingRelaxEnabled,
        input.agingDaysThreshold,
        input.agingExtraDiscountMinor,
        input.linkedMarketRuleId ?? null,
        input.negotiationNotes ?? null,
      ],
    );
    return mapPricingPolicyRow(result.rows[0]);
  }

  async deleteProductPricingPolicy(adminId: string, productId: string): Promise<boolean> {
    const result = await this.pool.query(
      `DELETE FROM ops.product_pricing_policies WHERE admin_id = $1 AND product_id = $2::uuid`,
      [adminId, productId],
    );
    return (result.rowCount ?? 0) > 0;
  }
}
