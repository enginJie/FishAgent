import type { Pool } from 'pg';
import type { GoodsKind } from './ops-domain.js';
import type {
  CouponBatchCostRecord,
  LedgerCostConfidence,
  LedgerSettingsRecord,
  OrderLedgerEntryRecord,
  ProductCostProfileRecord,
} from './ops-ledger-domain.js';
import type { ListOrderLedgerFilter, OpsLedgerRepository } from './ops-ledger-repository.js';

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function optionalIso(v: unknown): string | undefined {
  return v ? iso(v) : undefined;
}

function optionalNum(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function mapProductCost(row: Record<string, unknown>): ProductCostProfileRecord {
  return {
    productId: String(row.product_id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    purchaseCostMinor: optionalNum(row.purchase_cost_minor),
    refurbishCostMinor: Number(row.refurbish_cost_minor ?? 0),
    defaultShippingCostMinor: optionalNum(row.default_shipping_cost_minor),
    quantityOnHand: Number(row.quantity_on_hand ?? 1),
    acquiredAt: optionalIso(row.acquired_at),
    sourceMarketDealId: typeof row.source_market_deal_id === 'string' ? row.source_market_deal_id : undefined,
    sourceNote: typeof row.source_note === 'string' ? row.source_note : undefined,
    updatedAt: iso(row.updated_at),
  };
}

function mapBatchCost(row: Record<string, unknown>): CouponBatchCostRecord {
  return {
    batchId: String(row.batch_id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    unitCostMinor: Number(row.unit_cost_minor ?? 0),
    supplierNote: typeof row.supplier_note === 'string' ? row.supplier_note : undefined,
    updatedAt: iso(row.updated_at),
  };
}

function mapOrderLedger(row: Record<string, unknown>): OrderLedgerEntryRecord {
  return {
    orderId: String(row.order_id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    orderNo: String(row.order_no),
    goodsKind: String(row.goods_kind) as GoodsKind,
    grossRevenueMinor: Number(row.gross_revenue_minor ?? 0),
    refundMinor: Number(row.refund_minor ?? 0),
    itemCostMinor: Number(row.item_cost_minor ?? 0),
    shippingCostMinor: Number(row.shipping_cost_minor ?? 0),
    extraCostMinor: Number(row.extra_cost_minor ?? 0),
    platformFeeMinor: Number(row.platform_fee_minor ?? 0),
    netProfitMinor: Number(row.net_profit_minor ?? 0),
    costConfidence: String(row.cost_confidence) as LedgerCostConfidence,
    manualOverride: Boolean(row.manual_override),
    note: typeof row.note === 'string' ? row.note : undefined,
    orderCreatedAt: iso(row.order_created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresOpsLedgerRepository implements OpsLedgerRepository {
  constructor(private readonly pool: Pool) {}

  async getSettings(adminId: string): Promise<LedgerSettingsRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.ledger_settings WHERE admin_id = $1::uuid LIMIT 1`,
      [adminId],
    );
    if (!res.rows[0]) return undefined;
    const row = res.rows[0];
    return {
      adminId: String(row.admin_id),
      platformFeeBps: Number(row.platform_fee_bps ?? 60),
      defaultPhysicalShippingMinor: Number(row.default_physical_shipping_minor ?? 1200),
      updatedAt: iso(row.updated_at),
    };
  }

  async upsertSettings(adminId: string, input: { platformFeeBps: number; defaultPhysicalShippingMinor: number }): Promise<LedgerSettingsRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.ledger_settings (admin_id, platform_fee_bps, default_physical_shipping_minor)
       VALUES ($1::uuid, $2, $3)
       ON CONFLICT (admin_id)
       DO UPDATE SET
         platform_fee_bps = EXCLUDED.platform_fee_bps,
         default_physical_shipping_minor = EXCLUDED.default_physical_shipping_minor,
         updated_at = now()
       RETURNING *`,
      [adminId, input.platformFeeBps, input.defaultPhysicalShippingMinor],
    );
    const row = res.rows[0];
    return {
      adminId: String(row.admin_id),
      platformFeeBps: Number(row.platform_fee_bps),
      defaultPhysicalShippingMinor: Number(row.default_physical_shipping_minor),
      updatedAt: iso(row.updated_at),
    };
  }

  async getProductCostProfile(adminId: string, productId: string): Promise<ProductCostProfileRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.product_cost_profiles WHERE admin_id = $1::uuid AND product_id = $2::uuid LIMIT 1`,
      [adminId, productId],
    );
    return res.rows[0] ? mapProductCost(res.rows[0]) : undefined;
  }

  async listProductCostProfiles(adminId: string, accountId?: string): Promise<ProductCostProfileRecord[]> {
    const res = accountId
      ? await this.pool.query(
          `SELECT * FROM ops.product_cost_profiles WHERE admin_id = $1::uuid AND account_id = $2::uuid ORDER BY updated_at DESC`,
          [adminId, accountId],
        )
      : await this.pool.query(
          `SELECT * FROM ops.product_cost_profiles WHERE admin_id = $1::uuid ORDER BY updated_at DESC`,
          [adminId],
        );
    return res.rows.map(mapProductCost);
  }

  async upsertProductCostProfile(input: Omit<ProductCostProfileRecord, 'updatedAt'>): Promise<ProductCostProfileRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.product_cost_profiles (
         product_id, admin_id, account_id, purchase_cost_minor, refurbish_cost_minor,
         default_shipping_cost_minor, quantity_on_hand, acquired_at, source_market_deal_id, source_note
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::timestamptz, $9::uuid, $10)
       ON CONFLICT (product_id)
       DO UPDATE SET
         account_id = EXCLUDED.account_id,
         purchase_cost_minor = EXCLUDED.purchase_cost_minor,
         refurbish_cost_minor = EXCLUDED.refurbish_cost_minor,
         default_shipping_cost_minor = EXCLUDED.default_shipping_cost_minor,
         quantity_on_hand = EXCLUDED.quantity_on_hand,
         acquired_at = EXCLUDED.acquired_at,
         source_market_deal_id = EXCLUDED.source_market_deal_id,
         source_note = EXCLUDED.source_note,
         updated_at = now()
       RETURNING *`,
      [
        input.productId,
        input.adminId,
        input.accountId,
        input.purchaseCostMinor ?? null,
        input.refurbishCostMinor,
        input.defaultShippingCostMinor ?? null,
        input.quantityOnHand,
        input.acquiredAt ?? null,
        input.sourceMarketDealId ?? null,
        input.sourceNote ?? null,
      ],
    );
    return mapProductCost(res.rows[0]);
  }

  async getCouponBatchCost(adminId: string, batchId: string): Promise<CouponBatchCostRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.coupon_batch_costs WHERE admin_id = $1::uuid AND batch_id = $2::uuid LIMIT 1`,
      [adminId, batchId],
    );
    return res.rows[0] ? mapBatchCost(res.rows[0]) : undefined;
  }

  async listCouponBatchCosts(adminId: string, accountId?: string): Promise<CouponBatchCostRecord[]> {
    const res = accountId
      ? await this.pool.query(
          `SELECT * FROM ops.coupon_batch_costs WHERE admin_id = $1::uuid AND account_id = $2::uuid`,
          [adminId, accountId],
        )
      : await this.pool.query(
          `SELECT * FROM ops.coupon_batch_costs WHERE admin_id = $1::uuid`,
          [adminId],
        );
    return res.rows.map(mapBatchCost);
  }

  async upsertCouponBatchCost(input: Omit<CouponBatchCostRecord, 'updatedAt'>): Promise<CouponBatchCostRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.coupon_batch_costs (batch_id, admin_id, account_id, unit_cost_minor, supplier_note)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
       ON CONFLICT (batch_id)
       DO UPDATE SET
         account_id = EXCLUDED.account_id,
         unit_cost_minor = EXCLUDED.unit_cost_minor,
         supplier_note = EXCLUDED.supplier_note,
         updated_at = now()
       RETURNING *`,
      [input.batchId, input.adminId, input.accountId, input.unitCostMinor, input.supplierNote ?? null],
    );
    return mapBatchCost(res.rows[0]);
  }

  async getOrderLedgerEntry(adminId: string, orderId: string): Promise<OrderLedgerEntryRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.order_ledger_entries WHERE admin_id = $1::uuid AND order_id = $2::uuid LIMIT 1`,
      [adminId, orderId],
    );
    return res.rows[0] ? mapOrderLedger(res.rows[0]) : undefined;
  }

  async listOrderLedgerEntries(adminId: string, filter: ListOrderLedgerFilter = {}): Promise<OrderLedgerEntryRecord[]> {
    const clauses = ['admin_id = $1::uuid'];
    const params: unknown[] = [adminId];
    if (filter.accountId) {
      params.push(filter.accountId);
      clauses.push(`account_id = $${params.length}::uuid`);
    }
    if (filter.goodsKind) {
      params.push(filter.goodsKind);
      clauses.push(`goods_kind = $${params.length}`);
    }
    if (filter.from) {
      params.push(filter.from);
      clauses.push(`order_created_at >= $${params.length}::timestamptz`);
    }
    if (filter.to) {
      params.push(filter.to);
      clauses.push(`order_created_at <= $${params.length}::timestamptz`);
    }
    params.push(Math.max(1, Math.min(2000, filter.limit ?? 500)));
    const res = await this.pool.query(
      `SELECT * FROM ops.order_ledger_entries
       WHERE ${clauses.join(' AND ')}
       ORDER BY order_created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return res.rows.map(mapOrderLedger);
  }

  async upsertOrderLedgerEntry(input: Omit<OrderLedgerEntryRecord, 'updatedAt'>): Promise<OrderLedgerEntryRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.order_ledger_entries (
         order_id, admin_id, account_id, order_no, goods_kind,
         gross_revenue_minor, refund_minor, item_cost_minor, shipping_cost_minor,
         extra_cost_minor, platform_fee_minor, net_profit_minor,
         cost_confidence, manual_override, note, order_created_at
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::timestamptz)
       ON CONFLICT (order_id)
       DO UPDATE SET
         goods_kind = EXCLUDED.goods_kind,
         gross_revenue_minor = EXCLUDED.gross_revenue_minor,
         refund_minor = EXCLUDED.refund_minor,
         item_cost_minor = EXCLUDED.item_cost_minor,
         shipping_cost_minor = EXCLUDED.shipping_cost_minor,
         extra_cost_minor = EXCLUDED.extra_cost_minor,
         platform_fee_minor = EXCLUDED.platform_fee_minor,
         net_profit_minor = EXCLUDED.net_profit_minor,
         cost_confidence = EXCLUDED.cost_confidence,
         manual_override = EXCLUDED.manual_override,
         note = EXCLUDED.note,
         updated_at = now()
       RETURNING *`,
      [
        input.orderId,
        input.adminId,
        input.accountId,
        input.orderNo,
        input.goodsKind,
        input.grossRevenueMinor,
        input.refundMinor,
        input.itemCostMinor,
        input.shippingCostMinor,
        input.extraCostMinor,
        input.platformFeeMinor,
        input.netProfitMinor,
        input.costConfidence,
        input.manualOverride,
        input.note ?? null,
        input.orderCreatedAt,
      ],
    );
    return mapOrderLedger(res.rows[0]);
  }
}
