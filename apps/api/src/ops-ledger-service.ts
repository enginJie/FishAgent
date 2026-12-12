import type { Store } from './domain.js';
import { GOODS_KIND_SET, type GoodsKind } from './ops-domain.js';
import type { OpsRepository } from './ops-repository.js';
import {
  aggregateProfitTotals,
  calculateOrderProfit,
  renderOrderLedgerCsv,
  type CouponBatchCostRecord,
  type InventoryAgingReport,
  type LedgerCostConfidence,
  type LedgerSettingsRecord,
  type OrderLedgerEntryRecord,
  type ProductCostProfileRecord,
  type ProfitSummaryReport,
} from './ops-ledger-domain.js';
import type { OpsLedgerRepository } from './ops-ledger-repository.js';
import { createId, digestJson } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class OpsProfitLedgerService {
  constructor(
    private readonly repository: OpsLedgerRepository,
    private readonly opsRepository: OpsRepository,
    private readonly store: Store,
  ) {}

  async getSettings(adminId: string): Promise<LedgerSettingsRecord> {
    const existing = await this.repository.getSettings(adminId);
    return existing ?? {
      adminId,
      platformFeeBps: 60, // 0.6%
      defaultPhysicalShippingMinor: 1200, // ¥12.00
      updatedAt: new Date().toISOString(),
    };
  }

  async updateSettings(input: {
    adminId: string;
    platformFeeBps?: number;
    defaultPhysicalShippingMinor?: number;
    requestId: string;
    traceId: string;
  }): Promise<LedgerSettingsRecord> {
    const current = await this.getSettings(input.adminId);
    const platformFeeBps = input.platformFeeBps !== undefined
      ? Math.trunc(Number(input.platformFeeBps))
      : current.platformFeeBps;
    if (!Number.isFinite(platformFeeBps) || platformFeeBps < 0 || platformFeeBps > 3000) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'platformFeeBps 必须在 0 到 3000（0%~30%）之间');
    }
    const defaultPhysicalShippingMinor = input.defaultPhysicalShippingMinor !== undefined
      ? Math.trunc(Number(input.defaultPhysicalShippingMinor))
      : current.defaultPhysicalShippingMinor;
    if (!Number.isFinite(defaultPhysicalShippingMinor) || defaultPhysicalShippingMinor < 0 || defaultPhysicalShippingMinor > 10_000_000) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'defaultPhysicalShippingMinor 必须为非负整数（单位：分）');
    }
    const saved = await this.repository.upsertSettings(input.adminId, {
      platformFeeBps,
      defaultPhysicalShippingMinor,
    });
    await this.recordAudit(input.adminId, 'ops.ledger_settings.updated', input.adminId, input.requestId, input.traceId, {
      platformFeeBps,
      defaultPhysicalShippingMinor,
    });
    return saved;
  }

  async getProductCostProfile(adminId: string, productId: string): Promise<ProductCostProfileRecord> {
    if (!UUID_RE.test(productId)) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const product = await this.store.getProduct(adminId, productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const existing = await this.repository.getProductCostProfile(adminId, product.id);
    return existing ?? {
      productId: product.id,
      adminId,
      accountId: product.accountId,
      refurbishCostMinor: 0,
      quantityOnHand: 1,
      acquiredAt: product.createdAt,
      updatedAt: product.updatedAt,
    };
  }

  async upsertProductCostProfile(input: {
    adminId: string;
    productId: string;
    purchaseCostMinor?: number | null;
    refurbishCostMinor?: number;
    defaultShippingCostMinor?: number | null;
    quantityOnHand?: number;
    acquiredAt?: string | null;
    sourceMarketDealId?: string | null;
    sourceNote?: string | null;
    requestId: string;
    traceId: string;
  }): Promise<ProductCostProfileRecord> {
    if (!UUID_RE.test(input.productId)) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const product = await this.store.getProduct(input.adminId, input.productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const existing = await this.repository.getProductCostProfile(input.adminId, product.id);

    const purchaseCostMinor = input.purchaseCostMinor === null
      ? undefined
      : input.purchaseCostMinor !== undefined
        ? validateMinor(input.purchaseCostMinor, 'purchaseCostMinor')
        : existing?.purchaseCostMinor;
    const refurbishCostMinor = input.refurbishCostMinor !== undefined
      ? validateMinor(input.refurbishCostMinor, 'refurbishCostMinor')
      : (existing?.refurbishCostMinor ?? 0);
    const defaultShippingCostMinor = input.defaultShippingCostMinor === null
      ? undefined
      : input.defaultShippingCostMinor !== undefined
        ? validateMinor(input.defaultShippingCostMinor, 'defaultShippingCostMinor')
        : existing?.defaultShippingCostMinor;
    const quantityOnHand = input.quantityOnHand !== undefined
      ? validateMinor(input.quantityOnHand, 'quantityOnHand', 1_000_000)
      : (existing?.quantityOnHand ?? 1);
    const acquiredAt = input.acquiredAt === null
      ? undefined
      : input.acquiredAt !== undefined
        ? validateIso(input.acquiredAt, 'acquiredAt')
        : (existing?.acquiredAt ?? product.createdAt);
    const sourceMarketDealId = input.sourceMarketDealId === null
      ? undefined
      : input.sourceMarketDealId !== undefined
        ? input.sourceMarketDealId
        : existing?.sourceMarketDealId;
    const sourceNote = input.sourceNote === null
      ? undefined
      : input.sourceNote !== undefined
        ? (input.sourceNote.trim().slice(0, 500) || undefined)
        : existing?.sourceNote;

    const saved = await this.repository.upsertProductCostProfile({
      productId: product.id,
      adminId: input.adminId,
      accountId: product.accountId,
      purchaseCostMinor,
      refurbishCostMinor,
      defaultShippingCostMinor,
      quantityOnHand,
      acquiredAt,
      sourceMarketDealId,
      sourceNote,
    });
    await this.recordAudit(input.adminId, 'ops.product_cost.updated', product.id, input.requestId, input.traceId, {
      purchaseCostMinor: purchaseCostMinor ?? null,
      refurbishCostMinor,
      quantityOnHand,
    });
    return saved;
  }

  async getCouponBatchCost(adminId: string, batchId: string): Promise<CouponBatchCostRecord> {
    if (!batchId.trim()) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const batch = await this.store.getCouponBatch(adminId, batchId.trim());
    if (!batch) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const existing = await this.repository.getCouponBatchCost(adminId, batch.id);
    return existing ?? {
      batchId: batch.id,
      adminId,
      accountId: batch.accountId,
      unitCostMinor: 0,
      updatedAt: batch.updatedAt,
    };
  }

  async upsertCouponBatchCost(input: {
    adminId: string;
    batchId: string;
    unitCostMinor: number;
    supplierNote?: string | null;
    requestId: string;
    traceId: string;
  }): Promise<CouponBatchCostRecord> {
    if (!input.batchId.trim()) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const batch = await this.store.getCouponBatch(input.adminId, input.batchId.trim());
    if (!batch) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const unitCostMinor = validateMinor(input.unitCostMinor, 'unitCostMinor');
    const supplierNote = input.supplierNote === null
      ? undefined
      : input.supplierNote?.trim().slice(0, 500) || undefined;

    const saved = await this.repository.upsertCouponBatchCost({
      batchId: batch.id,
      adminId: input.adminId,
      accountId: batch.accountId,
      unitCostMinor,
      supplierNote,
    });
    await this.recordAudit(input.adminId, 'ops.coupon_batch_cost.updated', batch.id, input.requestId, input.traceId, {
      unitCostMinor,
    });
    return saved;
  }

  async recomputeOrders(adminId: string, options: { accountId?: string; accountIds?: string[]; forceOverride?: boolean } = {}): Promise<{ processed: number; updated: number }> {
    const settings = await this.getSettings(adminId);
    const allAccounts = (await this.store.listAccounts(adminId)).items;
    const allowedSet = options.accountIds ? new Set(options.accountIds) : undefined;
    const accounts = options.accountId
      ? allAccounts.filter((a) => a.id === options.accountId && (!allowedSet || allowedSet.has(a.id)))
      : allowedSet
        ? allAccounts.filter((a) => allowedSet.has(a.id))
        : allAccounts;

    const [pricingPolicies, productCosts, batchCosts] = await Promise.all([
      this.opsRepository.listProductPricingPolicies(adminId),
      this.repository.listProductCostProfiles(adminId, options.accountId),
      this.repository.listCouponBatchCosts(adminId, options.accountId),
    ]);
    const kindByProduct = new Map(pricingPolicies.map((p) => [p.productId, p.goodsKind]));
    const costByProduct = new Map(productCosts.map((c) => [c.productId, c]));
    const costByBatch = new Map(batchCosts.map((c) => [c.batchId, c]));

    // Build product -> bound coupon batch unit cost index for virtual orders
    const virtualCostByProduct = new Map<string, number>();
    for (const account of accounts) {
      const batches = (await this.store.listCouponBatches(adminId, { accountId: account.id, page: 1, pageSize: 200 })).items;
      for (const batch of batches) {
        const batchCost = costByBatch.get(batch.id);
        if (!batchCost) continue;
        const hydrated = await this.store.getCouponBatch(adminId, batch.id).catch(() => undefined) ?? batch;
        for (const binding of hydrated.bindings ?? []) {
          if (binding.status === 'active' && !virtualCostByProduct.has(binding.productId)) {
            virtualCostByProduct.set(binding.productId, batchCost.unitCostMinor);
          }
        }
      }
    }

    let processed = 0;
    let updated = 0;
    for (const account of accounts) {
      const orders = (await this.store.listOrders(adminId, { accountId: account.id, page: 1, pageSize: 500 })).items;
      for (const order of orders) {
        if (order.paymentStatus !== 'paid' && order.afterSalesStatus !== 'refunded') continue;
        processed += 1;

        const existing = await this.repository.getOrderLedgerEntry(adminId, order.id);
        if (existing?.manualOverride && !options.forceOverride) continue;

        const explicitKind = order.productId ? kindByProduct.get(order.productId) : undefined;
        const goodsKind: GoodsKind = explicitKind ?? (order.deliveryType === 'coupon_only' ? 'virtual' : 'physical');
        const refundMinor = order.afterSalesStatus === 'refunded' ? order.amountMinor : 0;

        let itemCostMinor = 0;
        let shippingCostMinor = 0;
        let costConfidence: LedgerCostConfidence = 'missing';

        if (goodsKind === 'virtual') {
          const boundCost = order.productId ? virtualCostByProduct.get(order.productId) : undefined;
          const prodProfile = order.productId ? costByProduct.get(order.productId) : undefined;
          if (boundCost !== undefined) {
            itemCostMinor = boundCost;
            costConfidence = 'exact';
          } else if (prodProfile?.purchaseCostMinor !== undefined) {
            itemCostMinor = prodProfile.purchaseCostMinor;
            costConfidence = 'exact';
          } else {
            itemCostMinor = 0;
            costConfidence = 'missing';
          }
          shippingCostMinor = 0;
        } else {
          const prodProfile = order.productId ? costByProduct.get(order.productId) : undefined;
          if (prodProfile?.purchaseCostMinor !== undefined) {
            itemCostMinor = prodProfile.purchaseCostMinor + prodProfile.refurbishCostMinor;
            shippingCostMinor = prodProfile.defaultShippingCostMinor ?? settings.defaultPhysicalShippingMinor;
            costConfidence = prodProfile.defaultShippingCostMinor !== undefined ? 'exact' : 'estimated';
          } else {
            itemCostMinor = 0;
            shippingCostMinor = refundMinor >= order.amountMinor ? 0 : settings.defaultPhysicalShippingMinor;
            costConfidence = 'missing';
          }
        }

        const calc = calculateOrderProfit({
          grossRevenueMinor: order.amountMinor,
          refundMinor,
          itemCostMinor,
          shippingCostMinor,
          extraCostMinor: 0,
          platformFeeBps: settings.platformFeeBps,
        });

        await this.repository.upsertOrderLedgerEntry({
          orderId: order.id,
          adminId,
          accountId: account.id,
          orderNo: order.orderNo,
          goodsKind,
          grossRevenueMinor: order.amountMinor,
          refundMinor,
          itemCostMinor,
          shippingCostMinor,
          extraCostMinor: 0,
          platformFeeMinor: calc.platformFeeMinor,
          netProfitMinor: calc.netProfitMinor,
          costConfidence,
          manualOverride: false,
          note: existing?.note,
          orderCreatedAt: order.createdAt,
        });
        updated += 1;
      }
    }

    return { processed, updated };
  }

  async listOrderLedger(adminId: string, filter: {
    accountId?: string;
    accountIds?: string[];
    goodsKind?: string;
    from?: string;
    to?: string;
    limit?: number;
    autoSync?: boolean;
  } = {}): Promise<OrderLedgerEntryRecord[]> {
    const goodsKind = filter.goodsKind ? normalizeGoodsKind(filter.goodsKind) : undefined;
    if (filter.autoSync !== false) {
      await this.recomputeOrders(adminId, { accountId: filter.accountId, accountIds: filter.accountIds });
    }
    const entries = await this.repository.listOrderLedgerEntries(adminId, {
      accountId: filter.accountId,
      goodsKind,
      from: filter.from,
      to: filter.to,
      limit: filter.accountIds ? Math.max(filter.limit ?? 200, 1000) : filter.limit,
    });
    if (!filter.accountIds) return entries;
    const allowedSet = new Set(filter.accountIds);
    const filtered = entries.filter((entry) => allowedSet.has(entry.accountId));
    return filter.limit !== undefined ? filtered.slice(0, filter.limit) : filtered;
  }

  async patchOrderLedger(input: {
    adminId: string;
    orderId: string;
    allowedAccountIds?: ReadonlySet<string>;
    goodsKind?: string;
    refundMinor?: number;
    itemCostMinor?: number;
    shippingCostMinor?: number;
    extraCostMinor?: number;
    platformFeeMinor?: number;
    note?: string | null;
    requestId: string;
    traceId: string;
  }): Promise<OrderLedgerEntryRecord> {
    if (!UUID_RE.test(input.orderId)) throw new ServiceError(404, 'NOT_FOUND', '订单账本记录不存在');
    // Ensure ledger has been computed at least once
    let existing = await this.repository.getOrderLedgerEntry(input.adminId, input.orderId);
    if (existing && input.allowedAccountIds && !input.allowedAccountIds.has(existing.accountId)) {
      throw new ServiceError(403, 'FORBIDDEN', 'account is outside this api key scope');
    }
    if (!existing) {
      if (input.allowedAccountIds) {
        // Check if the order exists under a disallowed account before recomputing allowed accounts only
        const allOrders = (await this.store.listOrders(input.adminId, { page: 1, pageSize: 500 })).items;
        const foundOrder = allOrders.find((order) => order.id === input.orderId);
        if (foundOrder && !input.allowedAccountIds.has(foundOrder.accountId)) {
          throw new ServiceError(403, 'FORBIDDEN', 'account is outside this api key scope');
        }
        await this.recomputeOrders(input.adminId, { accountIds: [...input.allowedAccountIds] });
      } else {
        await this.recomputeOrders(input.adminId);
      }
      existing = await this.repository.getOrderLedgerEntry(input.adminId, input.orderId);
    }
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', '订单账本记录不存在');
    if (input.allowedAccountIds && !input.allowedAccountIds.has(existing.accountId)) {
      throw new ServiceError(403, 'FORBIDDEN', 'account is outside this api key scope');
    }

    const settings = await this.getSettings(input.adminId);
    const goodsKind = input.goodsKind !== undefined ? normalizeGoodsKind(input.goodsKind) : existing.goodsKind;
    const refundMinor = input.refundMinor !== undefined ? validateMinor(input.refundMinor, 'refundMinor') : existing.refundMinor;
    const itemCostMinor = input.itemCostMinor !== undefined ? validateMinor(input.itemCostMinor, 'itemCostMinor') : existing.itemCostMinor;
    const shippingCostMinor = input.shippingCostMinor !== undefined ? validateMinor(input.shippingCostMinor, 'shippingCostMinor') : existing.shippingCostMinor;
    const extraCostMinor = input.extraCostMinor !== undefined ? validateMinor(input.extraCostMinor, 'extraCostMinor') : existing.extraCostMinor;
    const explicitPlatformFeeMinor = input.platformFeeMinor !== undefined ? validateMinor(input.platformFeeMinor, 'platformFeeMinor') : undefined;

    const calc = calculateOrderProfit({
      grossRevenueMinor: existing.grossRevenueMinor,
      refundMinor,
      itemCostMinor,
      shippingCostMinor,
      extraCostMinor,
      platformFeeBps: settings.platformFeeBps,
      explicitPlatformFeeMinor,
    });

    const saved = await this.repository.upsertOrderLedgerEntry({
      ...existing,
      goodsKind,
      refundMinor,
      itemCostMinor,
      shippingCostMinor,
      extraCostMinor,
      platformFeeMinor: calc.platformFeeMinor,
      netProfitMinor: calc.netProfitMinor,
      costConfidence: 'exact',
      manualOverride: true,
      note: input.note === null ? undefined : (input.note !== undefined ? (input.note.trim().slice(0, 500) || undefined) : existing.note),
    });

    await this.recordAudit(input.adminId, 'ops.order_ledger.patched', saved.orderId, input.requestId, input.traceId, {
      orderNo: saved.orderNo,
      itemCostMinor: saved.itemCostMinor,
      shippingCostMinor: saved.shippingCostMinor,
      netProfitMinor: saved.netProfitMinor,
    });
    return saved;
  }

  async getProfitSummary(input: {
    adminId: string;
    accountId?: string;
    accountIds?: string[];
    goodsKind?: string;
    from?: string;
    to?: string;
  }): Promise<ProfitSummaryReport> {
    const entries = await this.listOrderLedger(input.adminId, {
      accountId: input.accountId,
      accountIds: input.accountIds,
      goodsKind: input.goodsKind,
      from: input.from,
      to: input.to,
      limit: 2000,
    });
    const allowedSet = input.accountIds?.length ? new Set(input.accountIds) : undefined;
    const filtered = allowedSet ? entries.filter((e) => allowedSet.has(e.accountId)) : entries;

    const accounts = (await this.store.listAccounts(input.adminId)).items;
    const accountNames = new Map(accounts.map((a) => [a.id, a.displayName ?? a.id]));

    const physicalEntries = filtered.filter((e) => e.goodsKind === 'physical');
    const virtualEntries = filtered.filter((e) => e.goodsKind === 'virtual');

    const byAccMap = new Map<string, OrderLedgerEntryRecord[]>();
    for (const entry of filtered) {
      const bucket = byAccMap.get(entry.accountId) ?? [];
      bucket.push(entry);
      byAccMap.set(entry.accountId, bucket);
    }

    const byAccount = [...byAccMap.entries()].map(([accountId, accEntries]) => ({
      accountId,
      accountName: accountNames.get(accountId) ?? accountId,
      ...aggregateProfitTotals(accEntries),
    }));

    return {
      from: input.from,
      to: input.to,
      totals: aggregateProfitTotals(filtered),
      byGoodsKind: {
        physical: aggregateProfitTotals(physicalEntries),
        virtual: aggregateProfitTotals(virtualEntries),
      },
      byAccount,
    };
  }

  async getInventoryAging(adminId: string, accountId?: string, nowMs = Date.now(), accountIds?: string[]): Promise<InventoryAgingReport> {
    const allAccounts = (await this.store.listAccounts(adminId)).items;
    const allowedSet = accountIds ? new Set(accountIds) : undefined;
    const accounts = accountId
      ? allAccounts.filter((a) => a.id === accountId && (!allowedSet || allowedSet.has(a.id)))
      : allowedSet
        ? allAccounts.filter((a) => allowedSet.has(a.id))
        : allAccounts;
    const accountNames = new Map(accounts.map((a) => [a.id, a.displayName ?? a.id]));

    const [pricingPolicies, productCosts, batchCosts] = await Promise.all([
      this.opsRepository.listProductPricingPolicies(adminId),
      this.repository.listProductCostProfiles(adminId, accountId),
      this.repository.listCouponBatchCosts(adminId, accountId),
    ]);
    const kindByProduct = new Map(pricingPolicies.map((p) => [p.productId, p.goodsKind]));
    const costByProduct = new Map(productCosts.map((c) => [c.productId, c]));
    const costByBatch = new Map(batchCosts.map((c) => [c.batchId, c]));

    const physicalItems: InventoryAgingReport['physical']['items'] = [];
    const buckets = { d0_7: 0, d8_14: 0, d15_30: 0, d30_plus: 0 };

    for (const account of accounts) {
      const products = (await this.store.listProducts(adminId, { accountId: account.id, page: 1, pageSize: 200 })).items;
      for (const product of products) {
        if (product.status === 'archived') continue;
        const kind = kindByProduct.get(product.id) ?? 'physical';
        if (kind !== 'physical') continue;
        const cost = costByProduct.get(product.id);
        const qty = cost?.quantityOnHand ?? 1;
        if (qty <= 0) continue;
        const unitCostMinor = cost?.purchaseCostMinor !== undefined
          ? cost.purchaseCostMinor + cost.refurbishCostMinor
          : undefined;
        const capitalMinor = (unitCostMinor ?? 0) * qty;
        const baseTimeMs = Date.parse(cost?.acquiredAt ?? product.createdAt);
        const ageDays = Number.isFinite(baseTimeMs) ? Math.max(0, Math.floor((nowMs - baseTimeMs) / 86_400_000)) : 0;

        if (ageDays <= 7) buckets.d0_7 += 1;
        else if (ageDays <= 14) buckets.d8_14 += 1;
        else if (ageDays <= 30) buckets.d15_30 += 1;
        else buckets.d30_plus += 1;

        physicalItems.push({
          productId: product.id,
          accountId: account.id,
          accountName: accountNames.get(account.id) ?? account.id,
          title: product.title,
          listPriceMinor: product.priceMinor,
          unitCostMinor,
          quantityOnHand: qty,
          capitalMinor,
          ageDays,
          sourceNote: cost?.sourceNote,
        });
      }
    }

    physicalItems.sort((a, b) => b.ageDays - a.ageDays || b.capitalMinor - a.capitalMinor);
    const totalUnits = physicalItems.reduce((sum, i) => sum + i.quantityOnHand, 0);
    const totalPhysicalCapital = physicalItems.reduce((sum, i) => sum + i.capitalMinor, 0);
    const averageAgeDays = physicalItems.length > 0
      ? Number((physicalItems.reduce((sum, i) => sum + i.ageDays, 0) / physicalItems.length).toFixed(1))
      : 0;

    // Virtual coupon batches inventory value
    const virtualItems: InventoryAgingReport['virtual']['items'] = [];
    for (const account of accounts) {
      const batches = (await this.store.listCouponBatches(adminId, { accountId: account.id, page: 1, pageSize: 200 })).items;
      for (const batch of batches) {
        if (batch.status === 'voided' || batch.status === 'closed') continue;
        const hydrated = await this.store.getCouponBatch(adminId, batch.id).catch(() => undefined) ?? batch;
        const items = hydrated.items ?? [];
        const availableCount = items.length > 0
          ? items.filter((item) => item.status === 'available').length
          : (hydrated.availableCount ?? hydrated.totalCount ?? 0);
        const cost = costByBatch.get(batch.id);
        const unitCostMinor = cost?.unitCostMinor ?? 0;
        virtualItems.push({
          batchId: batch.id,
          accountId: account.id,
          accountName: accountNames.get(account.id) ?? account.id,
          label: batch.label?.trim() || batch.purpose || batch.id.slice(0, 8),
          availableCount,
          unitCostMinor,
          capitalMinor: availableCount * unitCostMinor,
          supplierNote: cost?.supplierNote,
        });
      }
    }

    const totalAvailableCards = virtualItems.reduce((sum, i) => sum + i.availableCount, 0);
    const totalVirtualCapital = virtualItems.reduce((sum, i) => sum + i.capitalMinor, 0);

    return {
      physical: {
        skuCount: physicalItems.length,
        totalUnits,
        totalCapitalMinor: totalPhysicalCapital,
        averageAgeDays,
        buckets,
        items: physicalItems,
      },
      virtual: {
        batchCount: virtualItems.length,
        totalAvailableCards,
        totalCapitalMinor: totalVirtualCapital,
        items: virtualItems,
      },
    };
  }

  async exportCsv(adminId: string, filter: { accountId?: string; accountIds?: string[]; goodsKind?: string; from?: string; to?: string } = {}): Promise<string> {
    const entries = await this.listOrderLedger(adminId, { ...filter, limit: 2000 });
    const accounts = (await this.store.listAccounts(adminId)).items;
    const accountNames = new Map(accounts.map((a) => [a.id, a.displayName ?? a.id]));
    return renderOrderLedgerCsv(entries, accountNames);
  }

  private async recordAudit(
    adminId: string,
    action: string,
    targetRef: string,
    requestId: string,
    traceId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.store.recordAudit({
      id: createId(),
      actorType: 'admin',
      actorId: adminId,
      action,
      targetRef,
      requestId,
      traceId,
      payloadDigest: digestJson(payload),
      createdAt: new Date().toISOString(),
    });
  }
}

function normalizeGoodsKind(raw: string): GoodsKind {
  const val = raw.trim().toLowerCase();
  if (!GOODS_KIND_SET.has(val)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'goodsKind 仅支持 physical / virtual');
  }
  return val as GoodsKind;
}

function validateMinor(raw: number, field: string, max = 1_000_000_000): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < 0 || n > max) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 必须是非负整数`);
  }
  return n;
}

function validateIso(raw: string, field: string): string {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 必须是合法 ISO 时间`);
  return new Date(ms).toISOString();
}
