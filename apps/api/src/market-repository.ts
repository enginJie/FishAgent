import type {
  AccountMarketPolicy,
  MarketActionMode,
  MarketAiEvalStatus,
  MarketDealActionStatus,
  MarketDealEventKind,
  MarketDealEventRecord,
  MarketInquireLogRecord,
  MarketInquireTriggerSource,
  MarketItemRecord,
  MarketItemStatus,
  MarketPriceBenchmarkRecord,
  MarketPriceSnapshotRecord,
  MarketSnapshotChangeKind,
  MarketWatchRuleRecord,
  MarketWatchRuleType,
} from './market-domain.js';
import { createId } from './security.js';

export interface CreateMarketWatchRuleRow {
  adminId: string;
  monitorAccountId: string;
  name: string;
  ruleType: MarketWatchRuleType;
  enabled: boolean;
  queryKeyword?: string;
  excludeKeywords: string[];
  targetItemId?: string;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  discountThresholdPct?: number;
  cityFilter?: string;
  freeShippingOnly: boolean;
  personalSellerOnly: boolean;
  pollIntervalSeconds: number;
  nightSlowdownEnabled: boolean;
  aiFilterEnabled: boolean;
  aiMinScore: number;
  aiCustomCriteria?: string;
  actionMode: MarketActionMode;
  inquireTemplate?: string;
  inquireMaxPerDay: number;
  nextRunAt: string;
}

export interface UpdateMarketWatchRuleRow {
  monitorAccountId?: string | null;
  name?: string;
  enabled?: boolean;
  queryKeyword?: string | null;
  excludeKeywords?: string[];
  targetItemId?: string | null;
  minPriceMinor?: number | null;
  maxPriceMinor?: number | null;
  discountThresholdPct?: number | null;
  cityFilter?: string | null;
  freeShippingOnly?: boolean;
  personalSellerOnly?: boolean;
  pollIntervalSeconds?: number;
  nightSlowdownEnabled?: boolean;
  aiFilterEnabled?: boolean;
  aiMinScore?: number;
  aiCustomCriteria?: string | null;
  actionMode?: MarketActionMode;
  inquireTemplate?: string | null;
  inquireMaxPerDay?: number;
  nextRunAt?: string;
}

export interface UpsertMarketItemRow {
  adminId: string;
  externalItemId: string;
  title: string;
  description?: string;
  categoryId?: string;
  imageUrls: string[];
  itemUrl: string;
  currentPriceMinor: number;
  status: MarketItemStatus;
  wantCount?: number;
  browseCount?: number;
  sellerRef?: string;
  sellerNickname?: string;
  sellerCity?: string;
  sellerCreditLabel?: string;
  sellerSoldCount?: number;
  sellerItemCount?: number;
  sellerGoodRemarkCount?: number;
  sellerBadRemarkCount?: number;
  xianyuPublishedAt?: string;
  detailFetched?: boolean;
  ruleId?: string;
  observedAt?: string;
}

export interface CreateMarketDealEventRow {
  adminId: string;
  ruleId: string;
  marketItemId: string;
  eventKind: MarketDealEventKind;
  priceMinor: number;
  benchmarkMedianMinor?: number;
  discountPct?: number;
  dedupeSignature: string;
  aiStatus: MarketAiEvalStatus;
  aiScore?: number;
  aiRealPriceMinor?: number;
  aiCondition?: string;
  aiRiskFlags: string[];
  aiSummary?: string;
  actionStatus: MarketDealActionStatus;
}

export interface CreateMarketInquireLogRow {
  adminId: string;
  accountId?: string;
  ruleId?: string;
  dealEventId?: string;
  marketItemId?: string;
  externalItemId: string;
  sellerRef: string;
  conversationId?: string;
  externalConversationRef?: string;
  triggerSource: MarketInquireTriggerSource;
  messageText: string;
  status: 'sent' | 'failed';
  errorCode?: string;
  errorMessage?: string;
  createdAt?: string;
}

export interface UpdateAccountMarketPolicyPatch {
  allowMarketScan?: boolean;
  marketCooldownUntil?: string | null;
  marketLastScanAt?: string;
  proxyUrlCiphertext?: string | null;
  proxyMasked?: string | null;
}

export interface MarketRepository {
  getAccountPolicy(accountId: string): Promise<AccountMarketPolicy>;
  getAccountProxyCiphertext(accountId: string): Promise<string | undefined>;
  updateAccountPolicy(accountId: string, patch: UpdateAccountMarketPolicyPatch): Promise<AccountMarketPolicy>;
  pauseRulesForAccount(accountId: string, reason: string): Promise<number>;
  detachAccountFromRules(accountId: string): Promise<number>;

  createRule(input: CreateMarketWatchRuleRow): Promise<MarketWatchRuleRecord>;
  listRules(adminId: string, query?: { enabled?: boolean }): Promise<MarketWatchRuleRecord[]>;
  getRule(adminId: string, ruleId: string): Promise<MarketWatchRuleRecord | undefined>;
  listDueRules(limit: number, now?: string): Promise<MarketWatchRuleRecord[]>;
  updateRule(adminId: string, ruleId: string, patch: UpdateMarketWatchRuleRow): Promise<MarketWatchRuleRecord | undefined>;
  recordRuleRunResult(ruleId: string, input: { status: string; error?: string; nextRunAt: string; consecutiveFailures: number; ranAt: string }): Promise<void>;
  deleteRule(adminId: string, ruleId: string): Promise<boolean>;

  upsertObservedItem(input: UpsertMarketItemRow): Promise<{
    item: MarketItemRecord;
    previousPriceMinor?: number;
    previousStatus?: MarketItemStatus;
    changeKind?: MarketSnapshotChangeKind;
    snapshotWritten: boolean;
  }>;
  listItems(adminId: string, query?: { keyword?: string; status?: MarketItemStatus; limit?: number }): Promise<MarketItemRecord[]>;
  getItemById(adminId: string, itemId: string): Promise<MarketItemRecord | undefined>;
  getItemByExternalId(adminId: string, externalItemId: string): Promise<MarketItemRecord | undefined>;
  listPriceHistory(adminId: string, marketItemId: string, limit?: number): Promise<MarketPriceSnapshotRecord[]>;

  recomputeBenchmarks(adminId: string, ruleId: string, now?: string): Promise<MarketPriceBenchmarkRecord[]>;
  getBenchmarks(adminId: string, ruleId: string): Promise<MarketPriceBenchmarkRecord[]>;

  createDealEvent(input: CreateMarketDealEventRow): Promise<{ deal: MarketDealEventRecord; deduplicated: boolean }>;
  listDealEvents(adminId: string, query?: { ruleId?: string; aiStatus?: MarketAiEvalStatus; limit?: number; since?: string }): Promise<MarketDealEventRecord[]>;
  getDealEvent(adminId: string, dealId: string): Promise<MarketDealEventRecord | undefined>;
  updateDealEvent(adminId: string, dealId: string, patch: Partial<Pick<MarketDealEventRecord, 'aiStatus' | 'aiScore' | 'aiRealPriceMinor' | 'aiCondition' | 'aiRiskFlags' | 'aiSummary' | 'actionStatus' | 'inquiredConversationId' | 'convertedProductId'>>): Promise<MarketDealEventRecord | undefined>;

  createInquireLog(input: CreateMarketInquireLogRow): Promise<MarketInquireLogRecord>;
  listInquireLogs(adminId: string, query?: { ruleId?: string; dealEventId?: string; limit?: number }): Promise<MarketInquireLogRecord[]>;
  countSentInquiriesSince(input: { adminId: string; ruleId?: string; accountId?: string; sellerRef?: string; sinceIso: string }): Promise<number>;
}

export function percentileCont(sorted: number[], p: number): number | undefined {
  if (sorted.length === 0) return undefined;
  if (sorted.length === 1) return Math.round(sorted[0]!);
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const weight = idx - lo;
  return Math.round(sorted[lo]! * (1 - weight) + sorted[hi]! * weight);
}

export class MemoryMarketRepository implements MarketRepository {
  private readonly policies = new Map<string, AccountMarketPolicy>();
  private readonly proxyCiphertexts = new Map<string, string>();
  private readonly rules = new Map<string, MarketWatchRuleRecord>();
  private readonly items = new Map<string, MarketItemRecord>();
  private readonly itemsByExternal = new Map<string, string>();
  private readonly snapshots: MarketPriceSnapshotRecord[] = [];
  private readonly benchmarks = new Map<string, MarketPriceBenchmarkRecord>();
  private readonly deals = new Map<string, MarketDealEventRecord>();
  private readonly dealDedupe = new Map<string, string>();
  private readonly inquireLogs: MarketInquireLogRecord[] = [];

  async getAccountPolicy(accountId: string): Promise<AccountMarketPolicy> {
    const existing = this.policies.get(accountId);
    return existing ? structuredClone(existing) : { accountId, allowMarketScan: false, hasProxy: false };
  }

  async getAccountProxyCiphertext(accountId: string): Promise<string | undefined> {
    return this.proxyCiphertexts.get(accountId);
  }

  async updateAccountPolicy(accountId: string, patch: UpdateAccountMarketPolicyPatch): Promise<AccountMarketPolicy> {
    const current = await this.getAccountPolicy(accountId);
    if (patch.proxyUrlCiphertext === null) {
      this.proxyCiphertexts.delete(accountId);
    } else if (patch.proxyUrlCiphertext !== undefined) {
      this.proxyCiphertexts.set(accountId, patch.proxyUrlCiphertext);
    }
    const hasProxy = this.proxyCiphertexts.has(accountId);
    const updated: AccountMarketPolicy = {
      accountId,
      allowMarketScan: patch.allowMarketScan !== undefined ? patch.allowMarketScan : current.allowMarketScan,
      marketCooldownUntil: patch.marketCooldownUntil === null ? undefined : patch.marketCooldownUntil !== undefined ? patch.marketCooldownUntil : current.marketCooldownUntil,
      marketLastScanAt: patch.marketLastScanAt !== undefined ? patch.marketLastScanAt : current.marketLastScanAt,
      hasProxy,
      proxyMasked: patch.proxyMasked === null ? undefined : patch.proxyMasked !== undefined ? patch.proxyMasked : (hasProxy ? current.proxyMasked : undefined),
    };
    this.policies.set(accountId, updated);
    return structuredClone(updated);
  }

  async pauseRulesForAccount(accountId: string, reason: string): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    for (const [id, rule] of this.rules.entries()) {
      if (rule.monitorAccountId === accountId && rule.enabled) {
        this.rules.set(id, { ...rule, enabled: false, lastStatus: 'paused_risk', lastError: reason, updatedAt: now });
        count += 1;
      }
    }
    return count;
  }

  async detachAccountFromRules(accountId: string): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    for (const [id, rule] of this.rules.entries()) {
      if (rule.monitorAccountId === accountId) {
        this.rules.set(id, { ...rule, monitorAccountId: undefined, enabled: false, lastStatus: 'account_removed', updatedAt: now });
        count += 1;
      }
    }
    this.policies.delete(accountId);
    this.proxyCiphertexts.delete(accountId);
    for (const log of this.inquireLogs) {
      if (log.accountId === accountId) {
        log.accountId = undefined;
        log.conversationId = undefined;
      }
    }
    return count;
  }

  async createRule(input: CreateMarketWatchRuleRow): Promise<MarketWatchRuleRecord> {
    const now = new Date().toISOString();
    const record: MarketWatchRuleRecord = {
      id: createId(),
      adminId: input.adminId,
      monitorAccountId: input.monitorAccountId,
      name: input.name,
      ruleType: input.ruleType,
      enabled: input.enabled,
      queryKeyword: input.queryKeyword,
      excludeKeywords: [...input.excludeKeywords],
      targetItemId: input.targetItemId,
      minPriceMinor: input.minPriceMinor,
      maxPriceMinor: input.maxPriceMinor,
      discountThresholdPct: input.discountThresholdPct,
      cityFilter: input.cityFilter,
      freeShippingOnly: input.freeShippingOnly,
      personalSellerOnly: input.personalSellerOnly,
      pollIntervalSeconds: input.pollIntervalSeconds,
      nightSlowdownEnabled: input.nightSlowdownEnabled,
      aiFilterEnabled: input.aiFilterEnabled,
      aiMinScore: input.aiMinScore,
      aiCustomCriteria: input.aiCustomCriteria,
      actionMode: input.actionMode,
      inquireTemplate: input.inquireTemplate,
      inquireMaxPerDay: input.inquireMaxPerDay,
      nextRunAt: input.nextRunAt,
      consecutiveFailures: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.rules.set(record.id, record);
    return structuredClone(record);
  }

  async listRules(adminId: string, query: { enabled?: boolean } = {}): Promise<MarketWatchRuleRecord[]> {
    return [...this.rules.values()]
      .filter((row) => row.adminId === adminId && (query.enabled === undefined || row.enabled === query.enabled))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((row) => structuredClone(row));
  }

  async getRule(adminId: string, ruleId: string): Promise<MarketWatchRuleRecord | undefined> {
    const row = this.rules.get(ruleId);
    return row && row.adminId === adminId ? structuredClone(row) : undefined;
  }

  async listDueRules(limit: number, now = new Date().toISOString()): Promise<MarketWatchRuleRecord[]> {
    const nowMs = Date.parse(now);
    return [...this.rules.values()]
      .filter((row) => row.enabled && row.monitorAccountId && Date.parse(row.nextRunAt) <= nowMs)
      .sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt))
      .slice(0, Math.max(1, limit))
      .map((row) => structuredClone(row));
  }

  async updateRule(adminId: string, ruleId: string, patch: UpdateMarketWatchRuleRow): Promise<MarketWatchRuleRecord | undefined> {
    const current = this.rules.get(ruleId);
    if (!current || current.adminId !== adminId) return undefined;
    const updated: MarketWatchRuleRecord = {
      ...current,
      monitorAccountId: patch.monitorAccountId === null ? undefined : patch.monitorAccountId ?? current.monitorAccountId,
      name: patch.name ?? current.name,
      enabled: patch.enabled ?? current.enabled,
      queryKeyword: patch.queryKeyword === null ? undefined : patch.queryKeyword ?? current.queryKeyword,
      excludeKeywords: patch.excludeKeywords ? [...patch.excludeKeywords] : current.excludeKeywords,
      targetItemId: patch.targetItemId === null ? undefined : patch.targetItemId ?? current.targetItemId,
      minPriceMinor: patch.minPriceMinor === null ? undefined : patch.minPriceMinor ?? current.minPriceMinor,
      maxPriceMinor: patch.maxPriceMinor === null ? undefined : patch.maxPriceMinor ?? current.maxPriceMinor,
      discountThresholdPct: patch.discountThresholdPct === null ? undefined : patch.discountThresholdPct ?? current.discountThresholdPct,
      cityFilter: patch.cityFilter === null ? undefined : patch.cityFilter ?? current.cityFilter,
      freeShippingOnly: patch.freeShippingOnly ?? current.freeShippingOnly,
      personalSellerOnly: patch.personalSellerOnly ?? current.personalSellerOnly,
      pollIntervalSeconds: patch.pollIntervalSeconds ?? current.pollIntervalSeconds,
      nightSlowdownEnabled: patch.nightSlowdownEnabled ?? current.nightSlowdownEnabled,
      aiFilterEnabled: patch.aiFilterEnabled ?? current.aiFilterEnabled,
      aiMinScore: patch.aiMinScore ?? current.aiMinScore,
      aiCustomCriteria: patch.aiCustomCriteria === null ? undefined : patch.aiCustomCriteria ?? current.aiCustomCriteria,
      actionMode: patch.actionMode ?? current.actionMode,
      inquireTemplate: patch.inquireTemplate === null ? undefined : patch.inquireTemplate ?? current.inquireTemplate,
      inquireMaxPerDay: patch.inquireMaxPerDay ?? current.inquireMaxPerDay,
      nextRunAt: patch.nextRunAt ?? current.nextRunAt,
      updatedAt: new Date().toISOString(),
    };
    this.rules.set(ruleId, updated);
    return structuredClone(updated);
  }

  async recordRuleRunResult(ruleId: string, input: { status: string; error?: string; nextRunAt: string; consecutiveFailures: number; ranAt: string }): Promise<void> {
    const current = this.rules.get(ruleId);
    if (!current) return;
    this.rules.set(ruleId, {
      ...current,
      lastRunAt: input.ranAt,
      lastStatus: input.status,
      lastError: input.error,
      nextRunAt: input.nextRunAt,
      consecutiveFailures: input.consecutiveFailures,
      updatedAt: input.ranAt,
    });
  }

  async deleteRule(adminId: string, ruleId: string): Promise<boolean> {
    const current = this.rules.get(ruleId);
    if (!current || current.adminId !== adminId) return false;
    this.rules.delete(ruleId);
    for (const key of [...this.benchmarks.keys()]) {
      if (key.startsWith(`${ruleId}:`)) this.benchmarks.delete(key);
    }
    return true;
  }

  async upsertObservedItem(input: UpsertMarketItemRow) {
    const now = input.observedAt ?? new Date().toISOString();
    const extKey = `${input.adminId}:${input.externalItemId}`;
    const existingId = this.itemsByExternal.get(extKey);
    const existing = existingId ? this.items.get(existingId) : undefined;

    if (!existing) {
      const item: MarketItemRecord = {
        id: createId(),
        adminId: input.adminId,
        externalItemId: input.externalItemId,
        title: input.title,
        description: input.description,
        categoryId: input.categoryId,
        imageUrls: [...input.imageUrls],
        itemUrl: input.itemUrl,
        currentPriceMinor: input.currentPriceMinor,
        initialPriceMinor: input.currentPriceMinor,
        lowestPriceMinor: input.currentPriceMinor,
        highestPriceMinor: input.currentPriceMinor,
        priceChangeCount: 0,
        status: input.status,
        wantCount: input.wantCount,
        browseCount: input.browseCount,
        sellerRef: input.sellerRef,
        sellerNickname: input.sellerNickname,
        sellerCity: input.sellerCity,
        sellerCreditLabel: input.sellerCreditLabel,
        sellerSoldCount: input.sellerSoldCount,
        sellerItemCount: input.sellerItemCount,
        sellerGoodRemarkCount: input.sellerGoodRemarkCount,
        sellerBadRemarkCount: input.sellerBadRemarkCount,
        xianyuPublishedAt: input.xianyuPublishedAt,
        firstSeenAt: now,
        lastSeenAt: now,
        lastDetailFetchedAt: input.detailFetched ? now : undefined,
      };
      this.items.set(item.id, item);
      this.itemsByExternal.set(extKey, item.id);
      this.snapshots.push({
        id: createId(),
        marketItemId: item.id,
        ruleId: input.ruleId,
        priceMinor: item.currentPriceMinor,
        status: item.status,
        wantCount: item.wantCount,
        browseCount: item.browseCount,
        changeKind: 'initial',
        observedAt: now,
      });
      return { item: structuredClone(item), changeKind: 'initial' as const, snapshotWritten: true };
    }

    const previousPriceMinor = existing.currentPriceMinor;
    const previousStatus = existing.status;
    const priceChanged = input.currentPriceMinor !== existing.currentPriceMinor;
    const statusChanged = input.status !== existing.status;

    const latestSnap = this.snapshots
      .filter((s) => s.marketItemId === existing.id)
      .sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0];
    const periodicDue = !latestSnap || Date.parse(now) - Date.parse(latestSnap.observedAt) >= 24 * 60 * 60 * 1000;

    let changeKind: MarketSnapshotChangeKind | undefined;
    if (priceChanged) changeKind = input.currentPriceMinor < existing.currentPriceMinor ? 'price_drop' : 'price_rise';
    else if (statusChanged) changeKind = 'status_change';
    else if (periodicDue) changeKind = 'periodic';

    const updated: MarketItemRecord = {
      ...existing,
      title: input.title || existing.title,
      description: input.description ?? existing.description,
      categoryId: input.categoryId ?? existing.categoryId,
      imageUrls: input.imageUrls.length > 0 ? [...input.imageUrls] : existing.imageUrls,
      currentPriceMinor: input.currentPriceMinor,
      lowestPriceMinor: Math.min(existing.lowestPriceMinor, input.currentPriceMinor),
      highestPriceMinor: Math.max(existing.highestPriceMinor, input.currentPriceMinor),
      priceChangeCount: priceChanged ? existing.priceChangeCount + 1 : existing.priceChangeCount,
      status: input.status,
      wantCount: input.wantCount ?? existing.wantCount,
      browseCount: input.browseCount ?? existing.browseCount,
      sellerRef: input.sellerRef ?? existing.sellerRef,
      sellerNickname: input.sellerNickname ?? existing.sellerNickname,
      sellerCity: input.sellerCity ?? existing.sellerCity,
      sellerCreditLabel: input.sellerCreditLabel ?? existing.sellerCreditLabel,
      sellerSoldCount: input.sellerSoldCount ?? existing.sellerSoldCount,
      sellerItemCount: input.sellerItemCount ?? existing.sellerItemCount,
      sellerGoodRemarkCount: input.sellerGoodRemarkCount ?? existing.sellerGoodRemarkCount,
      sellerBadRemarkCount: input.sellerBadRemarkCount ?? existing.sellerBadRemarkCount,
      xianyuPublishedAt: input.xianyuPublishedAt ?? existing.xianyuPublishedAt,
      lastSeenAt: now,
      lastDetailFetchedAt: input.detailFetched ? now : existing.lastDetailFetchedAt,
    };
    this.items.set(existing.id, updated);

    if (changeKind) {
      this.snapshots.push({
        id: createId(),
        marketItemId: existing.id,
        ruleId: input.ruleId,
        priceMinor: updated.currentPriceMinor,
        previousPriceMinor,
        status: updated.status,
        wantCount: updated.wantCount,
        browseCount: updated.browseCount,
        changeKind,
        observedAt: now,
      });
    }

    return {
      item: structuredClone(updated),
      previousPriceMinor,
      previousStatus,
      changeKind,
      snapshotWritten: Boolean(changeKind),
    };
  }

  async listItems(adminId: string, query: { keyword?: string; status?: MarketItemStatus; limit?: number } = {}): Promise<MarketItemRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const kw = query.keyword?.trim().toLowerCase();
    return [...this.items.values()]
      .filter((item) => {
        if (item.adminId !== adminId) return false;
        if (query.status && item.status !== query.status) return false;
        if (kw && !`${item.title} ${item.description ?? ''} ${item.externalItemId}`.toLowerCase().includes(kw)) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt))
      .slice(0, limit)
      .map((item) => structuredClone(item));
  }

  async getItemById(adminId: string, itemId: string): Promise<MarketItemRecord | undefined> {
    const row = this.items.get(itemId);
    return row && row.adminId === adminId ? structuredClone(row) : undefined;
  }

  async getItemByExternalId(adminId: string, externalItemId: string): Promise<MarketItemRecord | undefined> {
    const id = this.itemsByExternal.get(`${adminId}:${externalItemId}`);
    if (!id) return undefined;
    const row = this.items.get(id);
    return row ? structuredClone(row) : undefined;
  }

  async listPriceHistory(adminId: string, marketItemId: string, limit = 100): Promise<MarketPriceSnapshotRecord[]> {
    const item = this.items.get(marketItemId);
    if (!item || item.adminId !== adminId) return [];
    return this.snapshots
      .filter((s) => s.marketItemId === marketItemId)
      .sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt))
      .slice(-Math.max(1, Math.min(500, limit)))
      .map((s) => structuredClone(s));
  }

  async recomputeBenchmarks(adminId: string, ruleId: string, now = new Date().toISOString()): Promise<MarketPriceBenchmarkRecord[]> {
    const rule = this.rules.get(ruleId);
    if (!rule || rule.adminId !== adminId) return [];
    const nowMs = Date.parse(now);
    const results: MarketPriceBenchmarkRecord[] = [];
    const rejectedItems = new Set(
      [...this.deals.values()]
        .filter((d) => d.ruleId === ruleId && d.aiStatus === 'rejected')
        .map((d) => d.marketItemId),
    );

    for (const windowDays of [7, 30] as const) {
      const cutoff = nowMs - windowDays * 86_400_000;
      const itemIds = new Set(
        this.snapshots
          .filter((s) => s.ruleId === ruleId && Date.parse(s.observedAt) >= cutoff)
          .map((s) => s.marketItemId),
      );
      const validItems = [...itemIds]
        .map((id) => this.items.get(id))
        .filter((item): item is MarketItemRecord => {
          if (!item || item.adminId !== adminId) return false;
          if (rejectedItems.has(item.id)) return false;
          if (rule.minPriceMinor !== undefined && item.currentPriceMinor < rule.minPriceMinor) return false;
          return item.currentPriceMinor > 0;
        });

      const activePrices = validItems.filter((i) => i.status === 'active').map((i) => i.currentPriceMinor).sort((a, b) => a - b);
      const soldPrices = validItems.filter((i) => i.status === 'sold_or_removed').map((i) => i.currentPriceMinor).sort((a, b) => a - b);
      const allPrices = validItems.map((i) => i.currentPriceMinor).sort((a, b) => a - b);

      const key = `${ruleId}:${windowDays}`;
      const existing = this.benchmarks.get(key);
      const record: MarketPriceBenchmarkRecord = {
        id: existing?.id ?? createId(),
        adminId,
        ruleId,
        windowDays,
        sampleCount: validItems.length,
        activeMedianMinor: percentileCont(activePrices, 0.5),
        activeP25Minor: percentileCont(activePrices, 0.25),
        activeP10Minor: percentileCont(activePrices, 0.1),
        soldMedianMinor: percentileCont(soldPrices, 0.5),
        minObservedMinor: allPrices[0],
        maxObservedMinor: allPrices.at(-1),
        computedAt: now,
      };
      this.benchmarks.set(key, record);
      results.push(structuredClone(record));
    }
    return results;
  }

  async getBenchmarks(adminId: string, ruleId: string): Promise<MarketPriceBenchmarkRecord[]> {
    return ([7, 30] as const)
      .map((w) => this.benchmarks.get(`${ruleId}:${w}`))
      .filter((row): row is MarketPriceBenchmarkRecord => Boolean(row && row.adminId === adminId))
      .map((row) => structuredClone(row));
  }

  async createDealEvent(input: CreateMarketDealEventRow): Promise<{ deal: MarketDealEventRecord; deduplicated: boolean }> {
    const compound = `${input.ruleId}:${input.marketItemId}:${input.dedupeSignature}`;
    const existingId = this.dealDedupe.get(compound);
    if (existingId) {
      const existing = this.deals.get(existingId);
      if (existing) return { deal: this.enrichDeal(existing), deduplicated: true };
    }
    const record: MarketDealEventRecord = {
      id: createId(),
      adminId: input.adminId,
      ruleId: input.ruleId,
      marketItemId: input.marketItemId,
      eventKind: input.eventKind,
      priceMinor: input.priceMinor,
      benchmarkMedianMinor: input.benchmarkMedianMinor,
      discountPct: input.discountPct,
      dedupeSignature: input.dedupeSignature,
      aiStatus: input.aiStatus,
      aiScore: input.aiScore,
      aiRealPriceMinor: input.aiRealPriceMinor,
      aiCondition: input.aiCondition,
      aiRiskFlags: [...input.aiRiskFlags],
      aiSummary: input.aiSummary,
      actionStatus: input.actionStatus,
      createdAt: new Date().toISOString(),
    };
    this.deals.set(record.id, record);
    this.dealDedupe.set(compound, record.id);
    return { deal: this.enrichDeal(record), deduplicated: false };
  }

  async listDealEvents(adminId: string, query: { ruleId?: string; aiStatus?: MarketAiEvalStatus; limit?: number; since?: string } = {}): Promise<MarketDealEventRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const sinceMs = query.since ? Date.parse(query.since) : undefined;
    return [...this.deals.values()]
      .filter((row) => {
        if (row.adminId !== adminId) return false;
        if (query.ruleId && row.ruleId !== query.ruleId) return false;
        if (query.aiStatus && row.aiStatus !== query.aiStatus) return false;
        if (sinceMs && Number.isFinite(sinceMs) && Date.parse(row.createdAt) < sinceMs) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((row) => this.enrichDeal(row));
  }

  async getDealEvent(adminId: string, dealId: string): Promise<MarketDealEventRecord | undefined> {
    const row = this.deals.get(dealId);
    return row && row.adminId === adminId ? this.enrichDeal(row) : undefined;
  }

  async updateDealEvent(adminId: string, dealId: string, patch: Partial<Pick<MarketDealEventRecord, 'aiStatus' | 'aiScore' | 'aiRealPriceMinor' | 'aiCondition' | 'aiRiskFlags' | 'aiSummary' | 'actionStatus' | 'inquiredConversationId' | 'convertedProductId'>>): Promise<MarketDealEventRecord | undefined> {
    const current = this.deals.get(dealId);
    if (!current || current.adminId !== adminId) return undefined;
    const updated: MarketDealEventRecord = {
      ...current,
      ...patch,
      aiRiskFlags: patch.aiRiskFlags ? [...patch.aiRiskFlags] : current.aiRiskFlags,
    };
    this.deals.set(dealId, updated);
    return this.enrichDeal(updated);
  }

  async createInquireLog(input: CreateMarketInquireLogRow): Promise<MarketInquireLogRecord> {
    const record: MarketInquireLogRecord = {
      id: createId(),
      adminId: input.adminId,
      accountId: input.accountId,
      ruleId: input.ruleId,
      dealEventId: input.dealEventId,
      marketItemId: input.marketItemId,
      externalItemId: input.externalItemId,
      sellerRef: input.sellerRef,
      conversationId: input.conversationId,
      externalConversationRef: input.externalConversationRef,
      triggerSource: input.triggerSource,
      messageText: input.messageText,
      status: input.status,
      errorCode: input.errorCode,
      errorMessage: input.errorMessage,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.inquireLogs.push(record);
    return structuredClone(record);
  }

  async listInquireLogs(adminId: string, query: { ruleId?: string; dealEventId?: string; limit?: number } = {}): Promise<MarketInquireLogRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    return this.inquireLogs
      .filter((log) => {
        if (log.adminId !== adminId) return false;
        if (query.ruleId && log.ruleId !== query.ruleId) return false;
        if (query.dealEventId && log.dealEventId !== query.dealEventId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((log) => structuredClone(log));
  }

  async countSentInquiriesSince(input: { adminId: string; ruleId?: string; accountId?: string; sellerRef?: string; sinceIso: string }): Promise<number> {
    const sinceMs = Date.parse(input.sinceIso);
    return this.inquireLogs.filter((log) => {
      if (log.adminId !== input.adminId || log.status !== 'sent') return false;
      if (Date.parse(log.createdAt) < sinceMs) return false;
      if (input.ruleId && log.ruleId !== input.ruleId) return false;
      if (input.accountId && log.accountId !== input.accountId) return false;
      if (input.sellerRef && log.sellerRef !== input.sellerRef) return false;
      return true;
    }).length;
  }

  private enrichDeal(deal: MarketDealEventRecord): MarketDealEventRecord {
    const item = this.items.get(deal.marketItemId);
    const rule = this.rules.get(deal.ruleId);
    return structuredClone({
      ...deal,
      ruleName: rule?.name,
      item,
    });
  }
}
