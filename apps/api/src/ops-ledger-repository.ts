import type { GoodsKind } from './ops-domain.js';
import type {
  CouponBatchCostRecord,
  LedgerCostConfidence,
  LedgerSettingsRecord,
  OrderLedgerEntryRecord,
  ProductCostProfileRecord,
} from './ops-ledger-domain.js';

export interface ListOrderLedgerFilter {
  accountId?: string;
  goodsKind?: GoodsKind;
  from?: string;
  to?: string;
  limit?: number;
}

export interface OpsLedgerRepository {
  getSettings(adminId: string): Promise<LedgerSettingsRecord | undefined>;
  upsertSettings(adminId: string, input: { platformFeeBps: number; defaultPhysicalShippingMinor: number }): Promise<LedgerSettingsRecord>;

  getProductCostProfile(adminId: string, productId: string): Promise<ProductCostProfileRecord | undefined>;
  listProductCostProfiles(adminId: string, accountId?: string): Promise<ProductCostProfileRecord[]>;
  upsertProductCostProfile(input: Omit<ProductCostProfileRecord, 'updatedAt'>): Promise<ProductCostProfileRecord>;

  getCouponBatchCost(adminId: string, batchId: string): Promise<CouponBatchCostRecord | undefined>;
  listCouponBatchCosts(adminId: string, accountId?: string): Promise<CouponBatchCostRecord[]>;
  upsertCouponBatchCost(input: Omit<CouponBatchCostRecord, 'updatedAt'>): Promise<CouponBatchCostRecord>;

  getOrderLedgerEntry(adminId: string, orderId: string): Promise<OrderLedgerEntryRecord | undefined>;
  listOrderLedgerEntries(adminId: string, filter?: ListOrderLedgerFilter): Promise<OrderLedgerEntryRecord[]>;
  upsertOrderLedgerEntry(input: Omit<OrderLedgerEntryRecord, 'updatedAt'>): Promise<OrderLedgerEntryRecord>;
}

export class MemoryOpsLedgerRepository implements OpsLedgerRepository {
  private readonly settings = new Map<string, LedgerSettingsRecord>();
  private readonly productCosts = new Map<string, ProductCostProfileRecord>();
  private readonly batchCosts = new Map<string, CouponBatchCostRecord>();
  private readonly orderEntries = new Map<string, OrderLedgerEntryRecord>();

  async getSettings(adminId: string): Promise<LedgerSettingsRecord | undefined> {
    const found = this.settings.get(adminId);
    return found ? structuredClone(found) : undefined;
  }

  async upsertSettings(adminId: string, input: { platformFeeBps: number; defaultPhysicalShippingMinor: number }): Promise<LedgerSettingsRecord> {
    const next: LedgerSettingsRecord = {
      adminId,
      platformFeeBps: input.platformFeeBps,
      defaultPhysicalShippingMinor: input.defaultPhysicalShippingMinor,
      updatedAt: new Date().toISOString(),
    };
    this.settings.set(adminId, next);
    return structuredClone(next);
  }

  async getProductCostProfile(adminId: string, productId: string): Promise<ProductCostProfileRecord | undefined> {
    const found = this.productCosts.get(productId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listProductCostProfiles(adminId: string, accountId?: string): Promise<ProductCostProfileRecord[]> {
    return [...this.productCosts.values()]
      .filter((p) => p.adminId === adminId && (!accountId || p.accountId === accountId))
      .map((p) => structuredClone(p));
  }

  async upsertProductCostProfile(input: Omit<ProductCostProfileRecord, 'updatedAt'>): Promise<ProductCostProfileRecord> {
    const next: ProductCostProfileRecord = {
      ...input,
      updatedAt: new Date().toISOString(),
    };
    this.productCosts.set(input.productId, next);
    return structuredClone(next);
  }

  async getCouponBatchCost(adminId: string, batchId: string): Promise<CouponBatchCostRecord | undefined> {
    const found = this.batchCosts.get(batchId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listCouponBatchCosts(adminId: string, accountId?: string): Promise<CouponBatchCostRecord[]> {
    return [...this.batchCosts.values()]
      .filter((b) => b.adminId === adminId && (!accountId || b.accountId === accountId))
      .map((b) => structuredClone(b));
  }

  async upsertCouponBatchCost(input: Omit<CouponBatchCostRecord, 'updatedAt'>): Promise<CouponBatchCostRecord> {
    const next: CouponBatchCostRecord = {
      ...input,
      updatedAt: new Date().toISOString(),
    };
    this.batchCosts.set(input.batchId, next);
    return structuredClone(next);
  }

  async getOrderLedgerEntry(adminId: string, orderId: string): Promise<OrderLedgerEntryRecord | undefined> {
    const found = this.orderEntries.get(orderId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listOrderLedgerEntries(adminId: string, filter: ListOrderLedgerFilter = {}): Promise<OrderLedgerEntryRecord[]> {
    const fromMs = filter.from ? Date.parse(filter.from) : Number.NaN;
    const toMs = filter.to ? Date.parse(filter.to) : Number.NaN;
    const limit = Math.max(1, Math.min(2000, filter.limit ?? 500));
    return [...this.orderEntries.values()]
      .filter((e) => e.adminId === adminId)
      .filter((e) => !filter.accountId || e.accountId === filter.accountId)
      .filter((e) => !filter.goodsKind || e.goodsKind === filter.goodsKind)
      .filter((e) => {
        const ms = Date.parse(e.orderCreatedAt);
        if (Number.isFinite(fromMs) && ms < fromMs) return false;
        if (Number.isFinite(toMs) && ms > toMs) return false;
        return true;
      })
      .sort((a, b) => b.orderCreatedAt.localeCompare(a.orderCreatedAt))
      .slice(0, limit)
      .map((e) => structuredClone(e));
  }

  async upsertOrderLedgerEntry(input: Omit<OrderLedgerEntryRecord, 'updatedAt'>): Promise<OrderLedgerEntryRecord> {
    const next: OrderLedgerEntryRecord = {
      ...input,
      costConfidence: input.costConfidence as LedgerCostConfidence,
      updatedAt: new Date().toISOString(),
    };
    this.orderEntries.set(input.orderId, next);
    return structuredClone(next);
  }
}
