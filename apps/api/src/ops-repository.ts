import { createId } from './security.js';
import type {
  BuyerRiskEntryRecord,
  BuyerRiskLevel,
  BuyerRiskSource,
  GoodsKind,
  ProductPricingPolicyRecord,
} from './ops-domain.js';

export interface UpsertBuyerRiskInput {
  adminId: string;
  accountId?: string;
  buyerRef: string;
  buyerNickname?: string;
  riskLevel: BuyerRiskLevel;
  blockAutoDelivery: boolean;
  forceHandoff: boolean;
  reason: string;
  tags: string[];
  source: BuyerRiskSource;
}

export interface UpdateBuyerRiskInput {
  buyerNickname?: string | null;
  riskLevel?: BuyerRiskLevel;
  blockAutoDelivery?: boolean;
  forceHandoff?: boolean;
  reason?: string;
  tags?: string[];
}

export interface ListBuyerRiskFilter {
  accountId?: string;
  riskLevel?: BuyerRiskLevel;
  q?: string;
  limit?: number;
}

export interface UpsertProductPricingPolicyInput {
  productId: string;
  adminId: string;
  accountId: string;
  goodsKind: GoodsKind;
  firstOfferFloorMinor?: number | null;
  hardFloorMinor?: number | null;
  freeShippingFloorMinor?: number | null;
  agingRelaxEnabled: boolean;
  agingDaysThreshold: number;
  agingExtraDiscountMinor: number;
  linkedMarketRuleId?: string | null;
  negotiationNotes?: string | null;
}

export interface OpsRepository {
  // Buyer risk
  listBuyerRiskEntries(adminId: string, filter?: ListBuyerRiskFilter): Promise<BuyerRiskEntryRecord[]>;
  getBuyerRiskEntryById(adminId: string, id: string): Promise<BuyerRiskEntryRecord | undefined>;
  findBuyerRiskMatch(adminId: string, accountId: string, buyerRef: string): Promise<BuyerRiskEntryRecord | undefined>;
  upsertBuyerRiskEntry(input: UpsertBuyerRiskInput): Promise<BuyerRiskEntryRecord>;
  updateBuyerRiskEntry(adminId: string, id: string, patch: UpdateBuyerRiskInput): Promise<BuyerRiskEntryRecord | undefined>;
  deleteBuyerRiskEntry(adminId: string, id: string): Promise<boolean>;
  recordBuyerRiskHit(adminId: string, id: string, hitAt?: string): Promise<void>;

  // Product pricing policies
  getProductPricingPolicy(adminId: string, productId: string): Promise<ProductPricingPolicyRecord | undefined>;
  listProductPricingPolicies(adminId: string, productIds?: string[]): Promise<ProductPricingPolicyRecord[]>;
  upsertProductPricingPolicy(input: UpsertProductPricingPolicyInput): Promise<ProductPricingPolicyRecord>;
  deleteProductPricingPolicy(adminId: string, productId: string): Promise<boolean>;
}

export class MemoryOpsRepository implements OpsRepository {
  private readonly buyerRisks = new Map<string, BuyerRiskEntryRecord>();
  private readonly pricingPolicies = new Map<string, ProductPricingPolicyRecord>();

  async listBuyerRiskEntries(adminId: string, filter: ListBuyerRiskFilter = {}): Promise<BuyerRiskEntryRecord[]> {
    const q = filter.q?.trim().toLowerCase();
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    return [...this.buyerRisks.values()]
      .filter((entry) => entry.adminId === adminId)
      .filter((entry) => !filter.accountId || !entry.accountId || entry.accountId === filter.accountId)
      .filter((entry) => !filter.riskLevel || entry.riskLevel === filter.riskLevel)
      .filter((entry) => {
        if (!q) return true;
        return entry.buyerRef.toLowerCase().includes(q)
          || (entry.buyerNickname ?? '').toLowerCase().includes(q)
          || entry.reason.toLowerCase().includes(q)
          || entry.tags.some((t) => t.toLowerCase().includes(q));
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map((item) => structuredClone(item));
  }

  async getBuyerRiskEntryById(adminId: string, id: string): Promise<BuyerRiskEntryRecord | undefined> {
    const found = this.buyerRisks.get(id);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async findBuyerRiskMatch(adminId: string, accountId: string, buyerRef: string): Promise<BuyerRiskEntryRecord | undefined> {
    let globalMatch: BuyerRiskEntryRecord | undefined;
    for (const entry of this.buyerRisks.values()) {
      if (entry.adminId !== adminId || entry.buyerRef !== buyerRef) continue;
      if (entry.accountId === accountId) return structuredClone(entry);
      if (!entry.accountId) globalMatch = entry;
    }
    return globalMatch ? structuredClone(globalMatch) : undefined;
  }

  async upsertBuyerRiskEntry(input: UpsertBuyerRiskInput): Promise<BuyerRiskEntryRecord> {
    const now = new Date().toISOString();
    const existing = [...this.buyerRisks.values()].find(
      (entry) => entry.adminId === input.adminId
        && (entry.accountId ?? null) === (input.accountId ?? null)
        && entry.buyerRef === input.buyerRef,
    );
    if (existing) {
      const updated: BuyerRiskEntryRecord = {
        ...existing,
        buyerNickname: input.buyerNickname ?? existing.buyerNickname,
        riskLevel: input.riskLevel,
        blockAutoDelivery: input.blockAutoDelivery,
        forceHandoff: input.forceHandoff,
        reason: input.reason,
        tags: [...input.tags],
        source: input.source,
        updatedAt: now,
      };
      this.buyerRisks.set(updated.id, updated);
      return structuredClone(updated);
    }
    const created: BuyerRiskEntryRecord = {
      id: createId(),
      adminId: input.adminId,
      accountId: input.accountId,
      buyerRef: input.buyerRef,
      buyerNickname: input.buyerNickname,
      riskLevel: input.riskLevel,
      blockAutoDelivery: input.blockAutoDelivery,
      forceHandoff: input.forceHandoff,
      reason: input.reason,
      tags: [...input.tags],
      source: input.source,
      hitCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.buyerRisks.set(created.id, created);
    return structuredClone(created);
  }

  async updateBuyerRiskEntry(adminId: string, id: string, patch: UpdateBuyerRiskInput): Promise<BuyerRiskEntryRecord | undefined> {
    const existing = this.buyerRisks.get(id);
    if (!existing || existing.adminId !== adminId) return undefined;
    const updated: BuyerRiskEntryRecord = {
      ...existing,
      buyerNickname: patch.buyerNickname === null ? undefined : (patch.buyerNickname ?? existing.buyerNickname),
      riskLevel: patch.riskLevel ?? existing.riskLevel,
      blockAutoDelivery: patch.blockAutoDelivery ?? existing.blockAutoDelivery,
      forceHandoff: patch.forceHandoff ?? existing.forceHandoff,
      reason: patch.reason ?? existing.reason,
      tags: patch.tags ? [...patch.tags] : existing.tags,
      updatedAt: new Date().toISOString(),
    };
    this.buyerRisks.set(id, updated);
    return structuredClone(updated);
  }

  async deleteBuyerRiskEntry(adminId: string, id: string): Promise<boolean> {
    const existing = this.buyerRisks.get(id);
    if (!existing || existing.adminId !== adminId) return false;
    return this.buyerRisks.delete(id);
  }

  async recordBuyerRiskHit(adminId: string, id: string, hitAt = new Date().toISOString()): Promise<void> {
    const existing = this.buyerRisks.get(id);
    if (!existing || existing.adminId !== adminId) return;
    existing.hitCount += 1;
    existing.lastHitAt = hitAt;
    existing.updatedAt = hitAt;
  }

  async getProductPricingPolicy(adminId: string, productId: string): Promise<ProductPricingPolicyRecord | undefined> {
    const found = this.pricingPolicies.get(productId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listProductPricingPolicies(adminId: string, productIds?: string[]): Promise<ProductPricingPolicyRecord[]> {
    const allowed = productIds ? new Set(productIds) : undefined;
    return [...this.pricingPolicies.values()]
      .filter((item) => item.adminId === adminId && (!allowed || allowed.has(item.productId)))
      .map((item) => structuredClone(item));
  }

  async upsertProductPricingPolicy(input: UpsertProductPricingPolicyInput): Promise<ProductPricingPolicyRecord> {
    const now = new Date().toISOString();
    const existing = this.pricingPolicies.get(input.productId);
    const next: ProductPricingPolicyRecord = {
      productId: input.productId,
      adminId: input.adminId,
      accountId: input.accountId,
      goodsKind: input.goodsKind,
      firstOfferFloorMinor: input.firstOfferFloorMinor === null ? undefined : input.firstOfferFloorMinor,
      hardFloorMinor: input.hardFloorMinor === null ? undefined : input.hardFloorMinor,
      freeShippingFloorMinor: input.freeShippingFloorMinor === null ? undefined : input.freeShippingFloorMinor,
      agingRelaxEnabled: input.agingRelaxEnabled,
      agingDaysThreshold: input.agingDaysThreshold,
      agingExtraDiscountMinor: input.agingExtraDiscountMinor,
      linkedMarketRuleId: input.linkedMarketRuleId === null ? undefined : input.linkedMarketRuleId,
      negotiationNotes: input.negotiationNotes === null ? undefined : input.negotiationNotes,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.pricingPolicies.set(input.productId, next);
    return structuredClone(next);
  }

  async deleteProductPricingPolicy(adminId: string, productId: string): Promise<boolean> {
    const existing = this.pricingPolicies.get(productId);
    if (!existing || existing.adminId !== adminId) return false;
    return this.pricingPolicies.delete(productId);
  }
}
