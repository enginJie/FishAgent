import type { ProductRecord, Store } from './domain.js';
import type { MarketRepository } from './market-repository.js';
import type { NotificationService } from './notification-service.js';
import {
  BUYER_RISK_LEVEL_SET,
  BUYER_RISK_SOURCE_SET,
  GOODS_KIND_SET,
  computeEffectivePricingPolicy,
  normalizeBuyerRiskRef,
  type BuyerRiskEntryRecord,
  type BuyerRiskLevel,
  type BuyerRiskSource,
  type EffectiveProductPricingPolicy,
  type GoodsKind,
} from './ops-domain.js';
import type { ListBuyerRiskFilter, OpsRepository } from './ops-repository.js';
import { createId, digestJson } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface UpsertBuyerRiskCommand {
  adminId: string;
  accountId?: string;
  buyerRef: string;
  buyerNickname?: string;
  riskLevel: string;
  blockAutoDelivery?: boolean;
  forceHandoff?: boolean;
  reason: string;
  tags?: string[];
  source?: string;
  requestId: string;
  traceId: string;
}

export interface UpdateBuyerRiskCommand {
  adminId: string;
  entryId: string;
  buyerNickname?: string | null;
  riskLevel?: string;
  blockAutoDelivery?: boolean;
  forceHandoff?: boolean;
  reason?: string;
  tags?: string[];
  requestId: string;
  traceId: string;
}

export interface UpsertProductPricingCommand {
  adminId: string;
  productId: string;
  goodsKind?: string;
  firstOfferFloorMinor?: number | null;
  hardFloorMinor?: number | null;
  freeShippingFloorMinor?: number | null;
  agingRelaxEnabled?: boolean;
  agingDaysThreshold?: number;
  agingExtraDiscountMinor?: number;
  linkedMarketRuleId?: string | null;
  negotiationNotes?: string | null;
  requestId: string;
  traceId: string;
}

export class OpsRiskAndPricingService {
  constructor(
    private readonly repository: OpsRepository,
    private readonly store: Store,
    private readonly marketRepository?: MarketRepository,
    private readonly notifications?: NotificationService,
  ) {}

  async listBuyerRisk(adminId: string, filter: ListBuyerRiskFilter = {}): Promise<BuyerRiskEntryRecord[]> {
    if (filter.accountId && !UUID_RE.test(filter.accountId)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'accountId must be a valid uuid');
    }
    if (filter.riskLevel && !BUYER_RISK_LEVEL_SET.has(filter.riskLevel)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `invalid riskLevel: ${filter.riskLevel}`);
    }
    return this.repository.listBuyerRiskEntries(adminId, filter);
  }

  async upsertBuyerRisk(input: UpsertBuyerRiskCommand): Promise<BuyerRiskEntryRecord> {
    const buyerRef = normalizeBuyerRiskRef(input.buyerRef);
    if (!buyerRef) throw new ServiceError(422, 'VALIDATION_FAILED', 'buyerRef 不能为空且长度不得超过 120');

    const riskLevel = normalizeRiskLevel(input.riskLevel);
    const source = normalizeRiskSource(input.source ?? 'manual');
    const reason = input.reason.trim();
    if (!reason || reason.length > 500) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '风控原因必填且不得超过 500 字符');
    }

    let accountId: string | undefined;
    if (input.accountId?.trim()) {
      const candidate = input.accountId.trim();
      if (!UUID_RE.test(candidate)) throw new ServiceError(422, 'VALIDATION_FAILED', 'accountId 必须是合法 UUID');
      const account = await this.store.getAccount(input.adminId, candidate);
      if (!account) throw new ServiceError(404, 'NOT_FOUND', '目标账号不存在');
      accountId = account.id;
    }

    const defaultBlock = riskLevel === 'blacklist' || riskLevel === 'greylist';
    const defaultHandoff = riskLevel === 'blacklist';
    const entry = await this.repository.upsertBuyerRiskEntry({
      adminId: input.adminId,
      accountId,
      buyerRef,
      buyerNickname: input.buyerNickname?.trim().slice(0, 120) || undefined,
      riskLevel,
      blockAutoDelivery: input.blockAutoDelivery ?? (riskLevel === 'vip' ? false : defaultBlock),
      forceHandoff: input.forceHandoff ?? (riskLevel === 'vip' ? false : defaultHandoff),
      reason,
      tags: normalizeTags(input.tags),
      source,
    });

    await this.recordAudit(input.adminId, 'ops.buyer_risk.upserted', entry.id, input.requestId, input.traceId, accountId, {
      buyerRef: entry.buyerRef,
      riskLevel: entry.riskLevel,
      blockAutoDelivery: entry.blockAutoDelivery,
      forceHandoff: entry.forceHandoff,
    });
    return entry;
  }

  async updateBuyerRisk(input: UpdateBuyerRiskCommand): Promise<BuyerRiskEntryRecord> {
    if (!UUID_RE.test(input.entryId)) throw new ServiceError(404, 'NOT_FOUND', '风控记录不存在');
    const existing = await this.repository.getBuyerRiskEntryById(input.adminId, input.entryId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', '风控记录不存在');

    const riskLevel = input.riskLevel !== undefined ? normalizeRiskLevel(input.riskLevel) : undefined;
    const reason = input.reason !== undefined ? input.reason.trim() : undefined;
    if (reason !== undefined && (!reason || reason.length > 500)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '风控原因必填且不得超过 500 字符');
    }

    const updated = await this.repository.updateBuyerRiskEntry(input.adminId, input.entryId, {
      buyerNickname: input.buyerNickname === null ? null : input.buyerNickname?.trim().slice(0, 120),
      riskLevel,
      blockAutoDelivery: input.blockAutoDelivery,
      forceHandoff: input.forceHandoff,
      reason,
      tags: input.tags !== undefined ? normalizeTags(input.tags) : undefined,
    });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', '风控记录不存在');

    await this.recordAudit(input.adminId, 'ops.buyer_risk.updated', updated.id, input.requestId, input.traceId, updated.accountId, {
      buyerRef: updated.buyerRef,
      riskLevel: updated.riskLevel,
      blockAutoDelivery: updated.blockAutoDelivery,
      forceHandoff: updated.forceHandoff,
    });
    return updated;
  }

  async getBuyerRiskEntry(adminId: string, entryId: string): Promise<BuyerRiskEntryRecord | undefined> {
    if (!UUID_RE.test(entryId)) return undefined;
    return this.repository.getBuyerRiskEntryById(adminId, entryId);
  }

  async deleteBuyerRisk(adminId: string, entryId: string, requestId: string, traceId: string): Promise<{ deleted: true; id: string }> {
    if (!UUID_RE.test(entryId)) throw new ServiceError(404, 'NOT_FOUND', '风控记录不存在');
    const existing = await this.repository.getBuyerRiskEntryById(adminId, entryId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', '风控记录不存在');
    await this.repository.deleteBuyerRiskEntry(adminId, entryId);
    await this.recordAudit(adminId, 'ops.buyer_risk.deleted', entryId, requestId, traceId, existing.accountId, {
      buyerRef: existing.buyerRef,
      riskLevel: existing.riskLevel,
    });
    return { deleted: true, id: entryId };
  }

  async resolveBuyerRisk(adminId: string, accountId: string, rawBuyerRef: string | undefined): Promise<BuyerRiskEntryRecord | undefined> {
    const buyerRef = normalizeBuyerRiskRef(rawBuyerRef);
    if (!buyerRef) return undefined;
    return this.repository.findBuyerRiskMatch(adminId, accountId, buyerRef);
  }

  async recordBuyerRiskHitAndNotify(input: {
    adminId: string;
    accountId: string;
    entry: BuyerRiskEntryRecord;
    stage: 'auto_delivery' | 'auto_reply';
    refId: string;
    itemTitle?: string;
    actionTaken: string;
  }): Promise<void> {
    await this.repository.recordBuyerRiskHit(input.adminId, input.entry.id).catch(() => undefined);
    if (!this.notifications) return;

    const stageLabel = input.stage === 'auto_delivery' ? '自动发货拦截' : 'AI 客服强转人工';
    const levelLabel = input.entry.riskLevel === 'blacklist' ? '黑名单' : '灰名单';
    const severity = input.stage === 'auto_delivery' && input.entry.riskLevel === 'blacklist' ? 'critical' : 'high';
    const buyerLabel = input.entry.buyerNickname
      ? `${input.entry.buyerNickname} (${input.entry.buyerRef})`
      : input.entry.buyerRef;

    await this.notifications.publishEvent({
      adminId: input.adminId,
      accountId: input.accountId,
      eventType: 'buyer.risk_blocked',
      severity,
      dedupeKey: `buyer_risk:${input.stage}:${input.accountId}:${input.entry.buyerRef}:${input.refId}`,
      title: `【买家${levelLabel}·${stageLabel}】${buyerLabel}`,
      bodyMarkdown: [
        `- 触发环节：${stageLabel}（${input.actionTaken}）`,
        `- 买家 ID：${buyerLabel}`,
        input.itemTitle ? `- 涉及商品：${input.itemTitle}` : undefined,
        `- 关联单号/会话：${input.refId}`,
        `- 风控原因：${input.entry.reason}`,
        input.entry.tags.length > 0 ? `- 风险标签：${input.entry.tags.join('、')}` : undefined,
      ].filter(Boolean).join('\n'),
      payload: {
        entryId: input.entry.id,
        buyerRef: input.entry.buyerRef,
        riskLevel: input.entry.riskLevel,
        stage: input.stage,
        refId: input.refId,
        actionTaken: input.actionTaken,
      },
    }).catch(() => undefined);
  }

  async notifyPriceFloorBlocked(input: {
    adminId: string;
    accountId: string;
    conversationId: string;
    runId: string;
    productId?: string;
    productTitle?: string;
    buyerLabel: string;
    violatedAmountMinor: number;
    hardFloorMinor: number;
    matchedSnippet?: string;
  }): Promise<void> {
    if (!this.notifications) return;
    await this.notifications.publishEvent({
      adminId: input.adminId,
      accountId: input.accountId,
      eventType: 'auto_reply.price_floor_blocked',
      severity: 'high',
      dedupeKey: `price_floor:${input.accountId}:${input.runId}`,
      title: `【底价红线拦截】AI 拟报价 ¥${(input.violatedAmountMinor / 100).toFixed(2)} 低于底价 ¥${(input.hardFloorMinor / 100).toFixed(2)}`,
      bodyMarkdown: [
        `- 买家：${input.buyerLabel}`,
        input.productTitle ? `- 商品：${input.productTitle}` : undefined,
        `- 拟承诺价：¥${(input.violatedAmountMinor / 100).toFixed(2)}（商品有效底价：¥${(input.hardFloorMinor / 100).toFixed(2)}）`,
        input.matchedSnippet ? `- 命中片段：${input.matchedSnippet}` : undefined,
        `- 系统处理：已自动拦截外发并转交人工处理`,
      ].filter(Boolean).join('\n'),
      payload: {
        conversationId: input.conversationId,
        runId: input.runId,
        productId: input.productId,
        violatedAmountMinor: input.violatedAmountMinor,
        hardFloorMinor: input.hardFloorMinor,
      },
    }).catch(() => undefined);
  }

  async getProductPricingPolicy(adminId: string, productId: string): Promise<EffectiveProductPricingPolicy> {
    if (!UUID_RE.test(productId)) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const product = await this.store.getProduct(adminId, productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    return this.resolveEffectivePricingForProduct(adminId, product);
  }

  async resolveEffectivePricingForProduct(adminId: string, product: ProductRecord): Promise<EffectiveProductPricingPolicy> {
    const existing = await this.repository.getProductPricingPolicy(adminId, product.id);
    const now = new Date().toISOString();
    const base = existing ?? {
      productId: product.id,
      adminId,
      accountId: product.accountId,
      goodsKind: 'physical' as GoodsKind,
      agingRelaxEnabled: false,
      agingDaysThreshold: 14,
      agingExtraDiscountMinor: 0,
      createdAt: product.createdAt ?? now,
      updatedAt: product.updatedAt ?? now,
    };

    let marketMedian7dMinor: number | undefined;
    let marketMedian30dMinor: number | undefined;
    if (base.linkedMarketRuleId && this.marketRepository) {
      const benchmarks = await this.marketRepository.getBenchmarks(adminId, base.linkedMarketRuleId).catch(() => []);
      marketMedian7dMinor = benchmarks.find((b) => b.windowDays === 7)?.activeMedianMinor;
      marketMedian30dMinor = benchmarks.find((b) => b.windowDays === 30)?.activeMedianMinor;
    }

    return computeEffectivePricingPolicy(base, {
      listPriceMinor: product.priceMinor,
      productCreatedAt: product.createdAt,
      marketMedian7dMinor,
      marketMedian30dMinor,
    });
  }

  async upsertProductPricingPolicy(input: UpsertProductPricingCommand): Promise<EffectiveProductPricingPolicy> {
    if (!UUID_RE.test(input.productId)) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const product = await this.store.getProduct(input.adminId, input.productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');

    const existing = await this.repository.getProductPricingPolicy(input.adminId, product.id);
    const goodsKind = input.goodsKind !== undefined
      ? normalizeGoodsKind(input.goodsKind)
      : (existing?.goodsKind ?? 'physical');

    const firstOfferFloorMinor = normalizeOptionalMinor(input.firstOfferFloorMinor, existing?.firstOfferFloorMinor, 'firstOfferFloorMinor');
    const hardFloorMinor = normalizeOptionalMinor(input.hardFloorMinor, existing?.hardFloorMinor, 'hardFloorMinor');
    const freeShippingFloorMinor = normalizeOptionalMinor(input.freeShippingFloorMinor, existing?.freeShippingFloorMinor, 'freeShippingFloorMinor');

    if (hardFloorMinor !== undefined && firstOfferFloorMinor !== undefined && hardFloorMinor > firstOfferFloorMinor) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '绝对底价不得高于首轮可让价');
    }

    const agingRelaxEnabled = input.agingRelaxEnabled ?? existing?.agingRelaxEnabled ?? false;
    const agingDaysThreshold = input.agingDaysThreshold !== undefined
      ? Math.trunc(input.agingDaysThreshold)
      : (existing?.agingDaysThreshold ?? 14);
    if (!Number.isFinite(agingDaysThreshold) || agingDaysThreshold < 1 || agingDaysThreshold > 365) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '库龄放宽天数须在 1 到 365 之间');
    }

    const agingExtraDiscountMinor = input.agingExtraDiscountMinor !== undefined
      ? Math.trunc(input.agingExtraDiscountMinor)
      : (existing?.agingExtraDiscountMinor ?? 0);
    if (!Number.isFinite(agingExtraDiscountMinor) || agingExtraDiscountMinor < 0 || agingExtraDiscountMinor > 100_000_000) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '库龄额外让利金额不合法');
    }

    let linkedMarketRuleId: string | null | undefined;
    if (input.linkedMarketRuleId === null || input.linkedMarketRuleId === '') {
      linkedMarketRuleId = null;
    } else if (input.linkedMarketRuleId !== undefined) {
      if (!UUID_RE.test(input.linkedMarketRuleId)) {
        throw new ServiceError(422, 'VALIDATION_FAILED', 'linkedMarketRuleId 必须是合法 UUID');
      }
      if (this.marketRepository) {
        const rule = await this.marketRepository.getRule(input.adminId, input.linkedMarketRuleId);
        if (!rule) throw new ServiceError(404, 'NOT_FOUND', '关联的选品行情规则不存在');
      }
      linkedMarketRuleId = input.linkedMarketRuleId;
    } else {
      linkedMarketRuleId = existing?.linkedMarketRuleId ?? null;
    }

    const negotiationNotes = input.negotiationNotes === null
      ? null
      : input.negotiationNotes !== undefined
        ? (input.negotiationNotes.trim().slice(0, 1000) || null)
        : (existing?.negotiationNotes ?? null);

    await this.repository.upsertProductPricingPolicy({
      productId: product.id,
      adminId: input.adminId,
      accountId: product.accountId,
      goodsKind,
      firstOfferFloorMinor: firstOfferFloorMinor ?? null,
      hardFloorMinor: hardFloorMinor ?? null,
      freeShippingFloorMinor: freeShippingFloorMinor ?? null,
      agingRelaxEnabled,
      agingDaysThreshold,
      agingExtraDiscountMinor,
      linkedMarketRuleId,
      negotiationNotes,
    });

    await this.recordAudit(input.adminId, 'ops.product_pricing.updated', product.id, input.requestId, input.traceId, product.accountId, {
      goodsKind,
      firstOfferFloorMinor: firstOfferFloorMinor ?? null,
      hardFloorMinor: hardFloorMinor ?? null,
      agingRelaxEnabled,
    });

    return this.resolveEffectivePricingForProduct(input.adminId, product);
  }

  private async recordAudit(
    adminId: string,
    action: string,
    targetRef: string,
    requestId: string,
    traceId: string,
    accountId: string | undefined,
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
      accountId,
      createdAt: new Date().toISOString(),
    });
  }
}

function normalizeRiskLevel(raw: string): BuyerRiskLevel {
  const value = raw.trim().toLowerCase();
  if (!BUYER_RISK_LEVEL_SET.has(value)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `riskLevel 仅支持 blacklist / greylist / vip`);
  }
  return value as BuyerRiskLevel;
}

function normalizeRiskSource(raw: string): BuyerRiskSource {
  const value = raw.trim().toLowerCase();
  if (!BUYER_RISK_SOURCE_SET.has(value)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `无效的 source: ${raw}`);
  }
  return value as BuyerRiskSource;
}

function normalizeGoodsKind(raw: string): GoodsKind {
  const value = raw.trim().toLowerCase();
  if (!GOODS_KIND_SET.has(value)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `goodsKind 仅支持 physical / virtual`);
  }
  return value as GoodsKind;
}

function normalizeTags(raw: string[] | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    const cleaned = String(item ?? '').trim().slice(0, 32);
    if (cleaned) unique.add(cleaned);
    if (unique.size >= 10) break;
  }
  return [...unique];
}

function normalizeOptionalMinor(
  input: number | null | undefined,
  existing: number | undefined,
  field: string,
): number | undefined {
  if (input === null) return undefined;
  if (input === undefined) return existing;
  if (typeof input !== 'number' || !Number.isFinite(input) || input < 0 || input > 1_000_000_000) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 必须是非负整数（单位：分）`);
  }
  return Math.trunc(input);
}
