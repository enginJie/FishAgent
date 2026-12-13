import type { ProductRecord, Store } from './domain.js';
import {
  MARKET_DEFAULT_INQUIRE_TEMPLATE,
  MARKET_DEFAULT_POLL_INTERVAL_SECONDS,
  MARKET_INQUIRE_DAILY_ACCOUNT_MAX,
  MARKET_INQUIRE_SELLER_COOLDOWN_MS,
  MARKET_MAX_DETAIL_FETCHES_PER_RUN,
  MARKET_MIN_POLL_INTERVAL_SECONDS,
  type AccountMarketPolicy,
  type MarketAiEvalStatus,
  type MarketDealEventRecord,
  type MarketInquireLogRecord,
  type MarketInquireTriggerSource,
  type MarketItemRecord,
  type MarketItemStatus,
  type MarketPriceBenchmarkRecord,
  type MarketPriceSnapshotRecord,
  type MarketSearchCandidate,
  type MarketWatchRuleRecord,
  type MarketWatchRuleType,
} from './market-domain.js';
import { MarketDealEvaluator, evaluateCoarseRuleFilter } from './market-deal-evaluator.js';
import { AccountProxyRuntime, encryptAccountProxyUrl, validateAndNormalizeProxyUrl } from './market-proxy.js';
import { PerAccountScanCoordinator, computeNextMarketRunAt, computeRiskCooldown } from './market-rate-limiter.js';
import type { MarketRepository } from './market-repository.js';
import type { NotificationService } from './notification-service.js';
import { createId, digestJson } from './security.js';
import { ProductService, ServiceError } from './services.js';
import type { MarketInquirePort } from './xianyu-market-inquire.js';
import type { MarketSearchPort } from './xianyu-market-search.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface CreateWatchRuleInput {
  adminId: string;
  monitorAccountId: string;
  name: string;
  ruleType: MarketWatchRuleType;
  enabled?: boolean;
  queryKeyword?: string;
  excludeKeywords?: string[];
  targetItemId?: string;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  discountThresholdPct?: number;
  cityFilter?: string;
  freeShippingOnly?: boolean;
  personalSellerOnly?: boolean;
  pollIntervalSeconds?: number;
  nightSlowdownEnabled?: boolean;
  aiFilterEnabled?: boolean;
  aiMinScore?: number;
  aiCustomCriteria?: string;
  actionMode?: 'notify_only' | 'notify_and_inquire';
  inquireTemplate?: string;
  inquireMaxPerDay?: number;
  requestId: string;
  traceId: string;
}

export interface UpdateWatchRuleInput {
  adminId: string;
  ruleId: string;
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
  actionMode?: 'notify_only' | 'notify_and_inquire';
  inquireTemplate?: string | null;
  inquireMaxPerDay?: number;
  requestId: string;
  traceId: string;
}

export interface RunRuleSummary {
  ruleId: string;
  status: 'succeeded' | 'risk_cooldown' | 'skipped_cooldown' | 'failed';
  scannedCount: number;
  snapshotsWritten: number;
  detailsFetched: number;
  dealsCreated: number;
  notifiedCount: number;
  inquiredCount?: number;
  error?: string;
  nextRunAt: string;
}

export interface MarketServiceOptions {
  publicWebUrl?: string;
  inquirePort?: MarketInquirePort;
  proxyRuntime?: AccountProxyRuntime;
  encryptionKey?: string;
  allowPrivateProxy?: boolean;
}

export class MarketService {
  constructor(
    private readonly repository: MarketRepository,
    private readonly store: Store,
    private readonly searchPort: MarketSearchPort,
    private readonly evaluator: MarketDealEvaluator,
    private readonly notifications: NotificationService,
    private readonly products: ProductService,
    private readonly coordinator = new PerAccountScanCoordinator(),
    private readonly options: MarketServiceOptions = {},
  ) {}

  async getAccountPolicy(adminId: string, accountId: string): Promise<AccountMarketPolicy> {
    await this.assertAccountScope(adminId, accountId);
    return this.repository.getAccountPolicy(accountId);
  }

  async updateAccountPolicy(input: {
    adminId: string;
    accountId: string;
    allowMarketScan?: boolean;
    clearCooldown?: boolean;
    proxyUrl?: string | null;
    requestId: string;
    traceId: string;
  }): Promise<AccountMarketPolicy> {
    await this.assertAccountScope(input.adminId, input.accountId);
    let proxyUrlCiphertext: string | null | undefined;
    let proxyMasked: string | null | undefined;
    if (input.proxyUrl !== undefined) {
      const trimmed = typeof input.proxyUrl === 'string' ? input.proxyUrl.trim() : '';
      if (!trimmed) {
        proxyUrlCiphertext = null;
        proxyMasked = null;
      } else {
        const key = this.options.encryptionKey;
        if (!key) throw new ServiceError(500, 'ENCRYPTION_KEY_MISSING', '服务端未配置凭据加密密钥，无法保存代理配置');
        const validated = validateAndNormalizeProxyUrl(trimmed, { allowPrivate: this.options.allowPrivateProxy });
        proxyUrlCiphertext = encryptAccountProxyUrl(validated.normalizedUrl, key);
        proxyMasked = validated.maskedUrl;
      }
    }
    const updated = await this.repository.updateAccountPolicy(input.accountId, {
      allowMarketScan: input.allowMarketScan,
      ...(input.clearCooldown ? { marketCooldownUntil: null } : {}),
      ...(proxyUrlCiphertext !== undefined ? { proxyUrlCiphertext, proxyMasked } : {}),
    });
    if (input.proxyUrl !== undefined) {
      await this.options.proxyRuntime?.invalidate(input.accountId);
    }
    await this.recordAudit(input.adminId, 'market.account_policy.updated', input.accountId, input.requestId, input.traceId, {
      allowMarketScan: updated.allowMarketScan,
      clearCooldown: Boolean(input.clearCooldown),
      proxyUpdated: input.proxyUrl !== undefined,
      hasProxy: updated.hasProxy,
      proxyMasked: updated.proxyMasked ?? null,
    }, input.accountId);
    return updated;
  }

  async detachAccount(accountId: string): Promise<void> {
    await this.options.proxyRuntime?.invalidate(accountId);
    await this.repository.detachAccountFromRules(accountId);
  }

  async listRules(adminId: string, query?: { enabled?: boolean }): Promise<MarketWatchRuleRecord[]> {
    return this.repository.listRules(adminId, query);
  }

  async getRule(adminId: string, ruleId: string): Promise<MarketWatchRuleRecord | undefined> {
    if (!UUID_RE.test(ruleId)) return undefined;
    return this.repository.getRule(adminId, ruleId);
  }

  async getDealEvent(adminId: string, dealId: string): Promise<MarketDealEventRecord | undefined> {
    if (!UUID_RE.test(dealId)) return undefined;
    return this.repository.getDealEvent(adminId, dealId);
  }

  async createRule(input: CreateWatchRuleInput): Promise<MarketWatchRuleRecord> {
    await this.requireScanEnabledAccount(input.adminId, input.monitorAccountId);
    const ruleType = normalizeRuleType(input.ruleType);
    const name = normalizeText(input.name, '规则名称', 1, 100);
    const queryKeyword = ruleType === 'keyword_search' ? normalizeText(input.queryKeyword ?? '', '搜索关键词', 1, 120) : undefined;
    const targetItemId = ruleType === 'item_watch' ? extractXianyuItemId(input.targetItemId ?? '') : undefined;
    if (ruleType === 'item_watch' && !targetItemId) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '单品盯盘必须提供有效的闲鱼商品 ID 或链接');
    }
    const minPriceMinor = normalizeOptionalPriceMinor(input.minPriceMinor);
    const maxPriceMinor = normalizeOptionalPriceMinor(input.maxPriceMinor);
    if (minPriceMinor !== undefined && maxPriceMinor !== undefined && minPriceMinor > maxPriceMinor) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '最低价格不能大于最高价格');
    }
    const pollIntervalSeconds = normalizePollInterval(input.pollIntervalSeconds ?? MARKET_DEFAULT_POLL_INTERVAL_SECONDS);
    const aiMinScore = normalizeAiMinScore(input.aiMinScore ?? 70);
    const discountThresholdPct = normalizeDiscountPct(input.discountThresholdPct);

    const created = await this.repository.createRule({
      adminId: input.adminId,
      monitorAccountId: input.monitorAccountId,
      name,
      ruleType,
      enabled: input.enabled ?? true,
      queryKeyword,
      excludeKeywords: normalizeKeywords(input.excludeKeywords),
      targetItemId,
      minPriceMinor,
      maxPriceMinor,
      discountThresholdPct,
      cityFilter: input.cityFilter?.trim() || undefined,
      freeShippingOnly: input.freeShippingOnly === true,
      personalSellerOnly: input.personalSellerOnly !== false,
      pollIntervalSeconds,
      nightSlowdownEnabled: input.nightSlowdownEnabled !== false,
      aiFilterEnabled: input.aiFilterEnabled !== false,
      aiMinScore,
      aiCustomCriteria: input.aiCustomCriteria?.trim().slice(0, 500) || undefined,
      actionMode: input.actionMode === 'notify_and_inquire' ? 'notify_and_inquire' : 'notify_only',
      inquireTemplate: input.inquireTemplate?.trim().slice(0, 300) || undefined,
      inquireMaxPerDay: normalizeInquireLimit(input.inquireMaxPerDay ?? 3),
      nextRunAt: new Date().toISOString(),
    });

    await this.recordAudit(input.adminId, 'market.rule.created', created.id, input.requestId, input.traceId, {
      ruleType: created.ruleType,
      queryKeyword: created.queryKeyword ?? null,
      targetItemId: created.targetItemId ?? null,
      pollIntervalSeconds: created.pollIntervalSeconds,
    }, created.monitorAccountId);

    return created;
  }

  async updateRule(input: UpdateWatchRuleInput): Promise<MarketWatchRuleRecord> {
    if (!UUID_RE.test(input.ruleId)) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    const existing = await this.repository.getRule(input.adminId, input.ruleId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');

    if (input.monitorAccountId) {
      await this.requireScanEnabledAccount(input.adminId, input.monitorAccountId);
    }
    const minPriceMinor = input.minPriceMinor === null ? null : input.minPriceMinor !== undefined ? normalizeOptionalPriceMinor(input.minPriceMinor) : undefined;
    const maxPriceMinor = input.maxPriceMinor === null ? null : input.maxPriceMinor !== undefined ? normalizeOptionalPriceMinor(input.maxPriceMinor) : undefined;
    const effMin = minPriceMinor === null ? undefined : (minPriceMinor ?? existing.minPriceMinor);
    const effMax = maxPriceMinor === null ? undefined : (maxPriceMinor ?? existing.maxPriceMinor);
    if (effMin !== undefined && effMax !== undefined && effMin > effMax) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '最低价格不能大于最高价格');
    }

    const updated = await this.repository.updateRule(input.adminId, input.ruleId, {
      monitorAccountId: input.monitorAccountId,
      name: input.name !== undefined ? normalizeText(input.name, '规则名称', 1, 100) : undefined,
      enabled: input.enabled,
      queryKeyword: input.queryKeyword === null ? null : input.queryKeyword !== undefined ? normalizeText(input.queryKeyword, '搜索关键词', 1, 120) : undefined,
      excludeKeywords: input.excludeKeywords !== undefined ? normalizeKeywords(input.excludeKeywords) : undefined,
      targetItemId: input.targetItemId === null ? null : input.targetItemId !== undefined ? (extractXianyuItemId(input.targetItemId) ?? (() => { throw new ServiceError(422, 'VALIDATION_FAILED', '无效的商品 ID 或链接'); })()) : undefined,
      minPriceMinor,
      maxPriceMinor,
      discountThresholdPct: input.discountThresholdPct === null ? null : input.discountThresholdPct !== undefined ? normalizeDiscountPct(input.discountThresholdPct) : undefined,
      cityFilter: input.cityFilter === null ? null : input.cityFilter !== undefined ? (input.cityFilter.trim() || null) : undefined,
      freeShippingOnly: input.freeShippingOnly,
      personalSellerOnly: input.personalSellerOnly,
      pollIntervalSeconds: input.pollIntervalSeconds !== undefined ? normalizePollInterval(input.pollIntervalSeconds) : undefined,
      nightSlowdownEnabled: input.nightSlowdownEnabled,
      aiFilterEnabled: input.aiFilterEnabled,
      aiMinScore: input.aiMinScore !== undefined ? normalizeAiMinScore(input.aiMinScore) : undefined,
      aiCustomCriteria: input.aiCustomCriteria === null ? null : input.aiCustomCriteria !== undefined ? (input.aiCustomCriteria.trim().slice(0, 500) || null) : undefined,
      actionMode: input.actionMode,
      inquireTemplate: input.inquireTemplate === null ? null : input.inquireTemplate !== undefined ? (input.inquireTemplate.trim().slice(0, 300) || null) : undefined,
      inquireMaxPerDay: input.inquireMaxPerDay !== undefined ? normalizeInquireLimit(input.inquireMaxPerDay) : undefined,
    });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');

    await this.recordAudit(input.adminId, 'market.rule.updated', updated.id, input.requestId, input.traceId, {
      enabled: updated.enabled,
      pollIntervalSeconds: updated.pollIntervalSeconds,
    }, updated.monitorAccountId);
    return updated;
  }

  async deleteRule(input: { adminId: string; ruleId: string; requestId: string; traceId: string }): Promise<void> {
    if (!UUID_RE.test(input.ruleId)) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    const deleted = await this.repository.deleteRule(input.adminId, input.ruleId);
    if (!deleted) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    await this.recordAudit(input.adminId, 'market.rule.deleted', input.ruleId, input.requestId, input.traceId, { ruleId: input.ruleId });
  }

  async searchPreview(input: {
    adminId: string;
    accountId: string;
    keyword: string;
    minPriceMinor?: number;
    maxPriceMinor?: number;
    excludeKeywords?: string[];
    limit?: number;
  }): Promise<{ items: MarketSearchCandidate[]; hasMore: boolean }> {
    const keyword = normalizeText(input.keyword, '搜索关键词', 1, 120);
    await this.requireReadyScanAccount(input.adminId, input.accountId);
    const excludes = normalizeKeywords(input.excludeKeywords).map((kw) => kw.toLowerCase());
    const limit = Math.max(1, Math.min(30, Math.trunc(input.limit ?? 20)));

    const response = await this.coordinator.runExclusive(
      input.accountId,
      () => this.searchPort.searchItems({
        adminId: input.adminId,
        accountId: input.accountId,
        keyword,
        pageNumber: 1,
        rowsPerPage: 30,
        minPriceYuan: input.minPriceMinor !== undefined ? Math.floor(input.minPriceMinor / 100) : undefined,
        maxPriceYuan: input.maxPriceMinor !== undefined ? Math.ceil(input.maxPriceMinor / 100) : undefined,
      }),
      { skipGap: true },
    );

    await this.repository.updateAccountPolicy(input.accountId, { marketLastScanAt: new Date().toISOString() });

    if (!response.success) {
      if (response.riskTriggered) {
        await this.applyRiskCooldown(input.adminId, input.accountId, 1, response.errorCode ?? 'MARKET_SEARCH_RISK');
      }
      throw new ServiceError(502, response.errorCode ?? 'MARKET_SEARCH_FAILED', response.message ?? '闲鱼市场搜索失败');
    }

    const filtered = response.items
      .filter((item) => {
        if (input.minPriceMinor !== undefined && item.priceMinor < input.minPriceMinor) return false;
        if (input.maxPriceMinor !== undefined && item.priceMinor > input.maxPriceMinor) return false;
        const lowerTitle = item.title.toLowerCase();
        return !excludes.some((kw) => lowerTitle.includes(kw));
      })
      .slice(0, limit);

    return { items: filtered, hasMore: response.hasMore };
  }

  async runRuleNow(adminId: string, ruleId: string, options: { skipGap?: boolean } = {}): Promise<RunRuleSummary> {
    if (!UUID_RE.test(ruleId)) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    const rule = await this.repository.getRule(adminId, ruleId);
    if (!rule) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    if (!rule.monitorAccountId) {
      throw new ServiceError(409, 'MARKET_ACCOUNT_MISSING', '监控规则尚未绑定巡检账号');
    }
    return this.executeRule(rule, options);
  }

  async executeRule(rule: MarketWatchRuleRecord, options: { skipGap?: boolean } = {}): Promise<RunRuleSummary> {
    const now = new Date();
    const ranAt = now.toISOString();
    const accountId = rule.monitorAccountId;
    if (!accountId) {
      const nextRunAt = computeNextMarketRunAt({ pollIntervalSeconds: rule.pollIntervalSeconds, nightSlowdownEnabled: rule.nightSlowdownEnabled, now });
      return { ruleId: rule.id, status: 'failed', scannedCount: 0, snapshotsWritten: 0, detailsFetched: 0, dealsCreated: 0, notifiedCount: 0, error: 'monitorAccountId missing', nextRunAt };
    }

    const policy = await this.repository.getAccountPolicy(accountId);
    if (!policy.allowMarketScan) {
      const nextRunAt = computeNextMarketRunAt({ pollIntervalSeconds: rule.pollIntervalSeconds, nightSlowdownEnabled: rule.nightSlowdownEnabled, now });
      await this.repository.recordRuleRunResult(rule.id, { status: 'account_scan_disabled', error: '账号未开启巡检许可', nextRunAt, consecutiveFailures: rule.consecutiveFailures, ranAt });
      return { ruleId: rule.id, status: 'failed', scannedCount: 0, snapshotsWritten: 0, detailsFetched: 0, dealsCreated: 0, notifiedCount: 0, error: '账号未开启巡检许可', nextRunAt };
    }
    if (policy.marketCooldownUntil && Date.parse(policy.marketCooldownUntil) > now.getTime()) {
      await this.repository.recordRuleRunResult(rule.id, { status: 'skipped_cooldown', error: `账号风控冷却至 ${policy.marketCooldownUntil}`, nextRunAt: policy.marketCooldownUntil, consecutiveFailures: rule.consecutiveFailures, ranAt });
      return { ruleId: rule.id, status: 'skipped_cooldown', scannedCount: 0, snapshotsWritten: 0, detailsFetched: 0, dealsCreated: 0, notifiedCount: 0, error: '账号冷却中', nextRunAt: policy.marketCooldownUntil };
    }

    return this.coordinator.runExclusive(accountId, async () => {
      await this.repository.updateAccountPolicy(accountId, { marketLastScanAt: ranAt });

      let scannedCount = 0;
      let snapshotsWritten = 0;
      let detailsFetched = 0;
      let dealsCreated = 0;
      let notifiedCount = 0;
      let inquiredCount = 0;

      const existingBenchmarks = await this.repository.getBenchmarks(rule.adminId, rule.id);
      let benchmark7d = existingBenchmarks.find((b) => b.windowDays === 7);

      if (rule.ruleType === 'item_watch' && rule.targetItemId) {
        const detailRes = await this.searchPort.fetchItemDetail({ adminId: rule.adminId, accountId, externalItemId: rule.targetItemId });
        if (!detailRes.success && !detailRes.soldOrRemoved) {
          return this.handleRunFailure(rule, accountId, detailRes.riskTriggered, detailRes.errorCode ?? 'ITEM_DETAIL_FAILED', detailRes.message, now);
        }
        scannedCount = 1;
        detailsFetched = 1;
        const existingItem = await this.repository.getItemByExternalId(rule.adminId, rule.targetItemId);
        const priceMinor = detailRes.detail?.priceMinor ?? existingItem?.currentPriceMinor ?? 0;
        const status: MarketItemStatus = detailRes.soldOrRemoved ? 'sold_or_removed' : 'active';
        const observed = await this.repository.upsertObservedItem({
          adminId: rule.adminId,
          externalItemId: rule.targetItemId,
          title: detailRes.detail?.title ?? existingItem?.title ?? `商品 ${rule.targetItemId}`,
          description: detailRes.detail?.description,
          categoryId: detailRes.detail?.categoryId,
          imageUrls: detailRes.detail?.imageUrls ?? existingItem?.imageUrls ?? [],
          itemUrl: `https://www.goofish.com/item?id=${encodeURIComponent(rule.targetItemId)}`,
          currentPriceMinor: priceMinor,
          status,
          wantCount: detailRes.detail?.wantCount,
          browseCount: detailRes.detail?.browseCount,
          sellerRef: detailRes.detail?.seller?.sellerId,
          sellerNickname: detailRes.detail?.seller?.nickname,
          sellerCity: detailRes.detail?.seller?.city,
          sellerSoldCount: detailRes.detail?.seller?.soldCount,
          sellerItemCount: detailRes.detail?.seller?.itemCount,
          sellerGoodRemarkCount: detailRes.detail?.seller?.goodRemarkCount,
          sellerBadRemarkCount: detailRes.detail?.seller?.badRemarkCount,
          detailFetched: true,
          ruleId: rule.id,
          observedAt: ranAt,
        });
        if (observed.snapshotWritten) snapshotsWritten += 1;

        const benchmarks = await this.repository.recomputeBenchmarks(rule.adminId, rule.id, ranAt);
        benchmark7d = benchmarks.find((b) => b.windowDays === 7);

        if (status === 'active') {
          const verdict = evaluateCoarseRuleFilter({
            rule,
            candidate: {
              title: observed.item.title,
              priceMinor: observed.item.currentPriceMinor,
              city: observed.item.sellerCity,
              sellerNickname: observed.item.sellerNickname,
            },
            description: observed.item.description,
            previousPriceMinor: observed.previousPriceMinor,
            benchmark: benchmark7d,
            sellerItemCount: observed.item.sellerItemCount,
          });
          if (verdict.passed && verdict.eventKind) {
            const dealOutcome = await this.evaluateAndNotifyDeal({
              rule,
              accountId,
              item: observed.item,
              eventKind: verdict.eventKind,
              benchmark7d,
              discountPct: verdict.discountPct,
            });
            if (dealOutcome.created) dealsCreated += 1;
            if (dealOutcome.notified) notifiedCount += 1;
            if (dealOutcome.inquired) inquiredCount += 1;
          }
        }
      } else {
        const searchRes = await this.searchPort.searchItems({
          adminId: rule.adminId,
          accountId,
          keyword: rule.queryKeyword ?? '',
          pageNumber: 1,
          rowsPerPage: 30,
          sortField: 'create',
          sortValue: 'desc',
        });
        if (!searchRes.success) {
          return this.handleRunFailure(rule, accountId, searchRes.riskTriggered, searchRes.errorCode ?? 'MARKET_SEARCH_FAILED', searchRes.message, now);
        }
        scannedCount = searchRes.items.length;

        const dealCandidates: Array<{
          item: MarketItemRecord;
          eventKind: 'new_low_price' | 'price_drop' | 'below_benchmark';
          previousPriceMinor?: number;
          discountPct?: number;
        }> = [];

        for (const candidate of searchRes.items) {
          const observed = await this.repository.upsertObservedItem({
            adminId: rule.adminId,
            externalItemId: candidate.externalItemId,
            title: candidate.title,
            imageUrls: candidate.imageUrls,
            itemUrl: candidate.itemUrl,
            currentPriceMinor: candidate.priceMinor,
            status: 'active',
            wantCount: candidate.wantCount,
            sellerRef: candidate.sellerRef,
            sellerNickname: candidate.sellerNickname,
            sellerCity: candidate.city,
            sellerCreditLabel: candidate.sellerCreditLabel,
            xianyuPublishedAt: candidate.xianyuPublishedAt,
            ruleId: rule.id,
            observedAt: ranAt,
          });
          if (observed.snapshotWritten) snapshotsWritten += 1;

          // Only evaluate newly seen or price-dropped items to avoid wasting detail/AI calls.
          if (observed.changeKind !== 'initial' && observed.changeKind !== 'price_drop') continue;

          const verdict = evaluateCoarseRuleFilter({
            rule,
            candidate,
            description: observed.item.description,
            previousPriceMinor: observed.previousPriceMinor,
            benchmark: benchmark7d,
            sellerItemCount: observed.item.sellerItemCount,
          });
          if (verdict.passed && verdict.eventKind) {
            dealCandidates.push({
              item: observed.item,
              eventKind: verdict.eventKind,
              previousPriceMinor: observed.previousPriceMinor,
              discountPct: verdict.discountPct,
            });
          }
        }

        const benchmarks = await this.repository.recomputeBenchmarks(rule.adminId, rule.id, ranAt);
        benchmark7d = benchmarks.find((b) => b.windowDays === 7);

        for (const entry of dealCandidates.slice(0, MARKET_MAX_DETAIL_FETCHES_PER_RUN)) {
          let currentItem = entry.item;
          let effectiveDiscountPct = entry.discountPct;
          const detailRes = await this.searchPort.fetchItemDetail({ adminId: rule.adminId, accountId, externalItemId: currentItem.externalItemId });
          if (detailRes.riskTriggered) {
            return this.handleRunFailure(rule, accountId, true, detailRes.errorCode ?? 'DETAIL_RISK', detailRes.message, now);
          }
          if (detailRes.success && detailRes.detail && !detailRes.soldOrRemoved) {
            detailsFetched += 1;
            const enriched = await this.repository.upsertObservedItem({
              adminId: rule.adminId,
              externalItemId: currentItem.externalItemId,
              title: detailRes.detail.title ?? currentItem.title,
              description: detailRes.detail.description,
              categoryId: detailRes.detail.categoryId,
              imageUrls: detailRes.detail.imageUrls ?? currentItem.imageUrls,
              itemUrl: currentItem.itemUrl,
              currentPriceMinor: detailRes.detail.priceMinor ?? currentItem.currentPriceMinor,
              status: 'active',
              wantCount: detailRes.detail.wantCount ?? currentItem.wantCount,
              browseCount: detailRes.detail.browseCount,
              sellerRef: detailRes.detail.seller?.sellerId ?? currentItem.sellerRef,
              sellerNickname: detailRes.detail.seller?.nickname ?? currentItem.sellerNickname,
              sellerCity: detailRes.detail.seller?.city ?? currentItem.sellerCity,
              sellerSoldCount: detailRes.detail.seller?.soldCount,
              sellerItemCount: detailRes.detail.seller?.itemCount,
              sellerGoodRemarkCount: detailRes.detail.seller?.goodRemarkCount,
              sellerBadRemarkCount: detailRes.detail.seller?.badRemarkCount,
              detailFetched: true,
              ruleId: rule.id,
              observedAt: ranAt,
            });
            currentItem = enriched.item;
            // Re-run coarse filter with full description & seller item count
            const postDetailVerdict = evaluateCoarseRuleFilter({
              rule,
              candidate: {
                title: currentItem.title,
                priceMinor: currentItem.currentPriceMinor,
                city: currentItem.sellerCity,
                sellerNickname: currentItem.sellerNickname,
              },
              description: currentItem.description,
              previousPriceMinor: entry.previousPriceMinor,
              benchmark: benchmark7d,
              sellerItemCount: currentItem.sellerItemCount,
            });
            if (!postDetailVerdict.passed) continue;
            if (postDetailVerdict.discountPct !== undefined) effectiveDiscountPct = postDetailVerdict.discountPct;
          } else if (effectiveDiscountPct === undefined && benchmark7d?.activeMedianMinor && benchmark7d.activeMedianMinor > 0) {
            effectiveDiscountPct = Number((((benchmark7d.activeMedianMinor - currentItem.currentPriceMinor) / benchmark7d.activeMedianMinor) * 100).toFixed(2));
          }

          const dealOutcome = await this.evaluateAndNotifyDeal({
            rule,
            accountId,
            item: currentItem,
            eventKind: entry.eventKind,
            benchmark7d,
            discountPct: effectiveDiscountPct,
          });
          if (dealOutcome.created) dealsCreated += 1;
          if (dealOutcome.notified) notifiedCount += 1;
          if (dealOutcome.inquired) inquiredCount += 1;
        }
      }

      const nextRunAt = computeNextMarketRunAt({ pollIntervalSeconds: rule.pollIntervalSeconds, nightSlowdownEnabled: rule.nightSlowdownEnabled, now });
      await this.repository.recordRuleRunResult(rule.id, {
        status: 'succeeded',
        error: undefined,
        nextRunAt,
        consecutiveFailures: 0,
        ranAt,
      });

      return {
        ruleId: rule.id,
        status: 'succeeded',
        scannedCount,
        snapshotsWritten,
        detailsFetched,
        dealsCreated,
        notifiedCount,
        inquiredCount,
        nextRunAt,
      };
    }, { skipGap: options.skipGap });
  }

  async listItems(adminId: string, query?: { keyword?: string; status?: MarketItemStatus; limit?: number }): Promise<MarketItemRecord[]> {
    return this.repository.listItems(adminId, query);
  }

  async getItemPriceHistory(adminId: string, itemIdOrExternalId: string, limit = 100): Promise<{ item: MarketItemRecord; snapshots: MarketPriceSnapshotRecord[] }> {
    const byId = UUID_RE.test(itemIdOrExternalId) ? await this.repository.getItemById(adminId, itemIdOrExternalId) : undefined;
    const item = byId ?? await this.repository.getItemByExternalId(adminId, extractXianyuItemId(itemIdOrExternalId) ?? itemIdOrExternalId);
    if (!item) throw new ServiceError(404, 'NOT_FOUND', 'market item not found');
    const snapshots = await this.repository.listPriceHistory(adminId, item.id, limit);
    return { item, snapshots };
  }

  async getRuleBenchmarks(adminId: string, ruleId: string): Promise<{ rule: MarketWatchRuleRecord; benchmarks: MarketPriceBenchmarkRecord[] }> {
    if (!UUID_RE.test(ruleId)) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    const rule = await this.repository.getRule(adminId, ruleId);
    if (!rule) throw new ServiceError(404, 'NOT_FOUND', 'watch rule not found');
    let benchmarks = await this.repository.getBenchmarks(adminId, rule.id);
    if (benchmarks.length === 0) {
      benchmarks = await this.repository.recomputeBenchmarks(adminId, rule.id);
    }
    return { rule, benchmarks };
  }

  async listDeals(adminId: string, query?: { ruleId?: string; aiStatus?: MarketAiEvalStatus; limit?: number; since?: string }): Promise<MarketDealEventRecord[]> {
    return this.repository.listDealEvents(adminId, query);
  }

  async evaluateDeal(adminId: string, dealId: string, customCriteria?: string): Promise<MarketDealEventRecord> {
    if (!UUID_RE.test(dealId)) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');
    const deal = await this.repository.getDealEvent(adminId, dealId);
    if (!deal || !deal.item) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');
    const rule = await this.repository.getRule(adminId, deal.ruleId);
    const accountId = rule?.monitorAccountId;
    if (!accountId) throw new ServiceError(409, 'MARKET_ACCOUNT_MISSING', '无法确定用于模型路由的账号');
    const benchmarks = await this.repository.getBenchmarks(adminId, deal.ruleId);
    const evaluated = await this.evaluator.evaluate({
      adminId,
      accountId,
      item: deal.item,
      rule,
      benchmark: benchmarks.find((b) => b.windowDays === 7),
      customCriteria,
    });
    const updated = await this.repository.updateDealEvent(adminId, dealId, {
      aiStatus: evaluated.status,
      aiScore: evaluated.assessment?.score,
      aiRealPriceMinor: evaluated.assessment?.realPriceMinor,
      aiCondition: evaluated.assessment?.conditionGrade,
      aiRiskFlags: evaluated.assessment?.riskFlags ?? [],
      aiSummary: evaluated.assessment?.summary ?? evaluated.errorMessage,
      actionStatus: evaluated.status === 'rejected' ? 'filtered_out' : deal.actionStatus,
    });
    return updated ?? deal;
  }

  async evaluateExternalItem(input: {
    adminId: string;
    externalItemId: string;
    accountId: string;
    customCriteria?: string;
  }): Promise<{ item: MarketItemRecord; evaluation: Awaited<ReturnType<MarketDealEvaluator['evaluate']>> }> {
    const cleanId = extractXianyuItemId(input.externalItemId);
    if (!cleanId) throw new ServiceError(422, 'VALIDATION_FAILED', '无效的闲鱼商品 ID 或链接');
    await this.requireReadyScanAccount(input.adminId, input.accountId);
    const detailRes = await this.searchPort.fetchItemDetail({ adminId: input.adminId, accountId: input.accountId, externalItemId: cleanId });
    if (!detailRes.success || !detailRes.detail) {
      throw new ServiceError(502, detailRes.errorCode ?? 'ITEM_DETAIL_FAILED', detailRes.message ?? '获取闲鱼商品详情失败');
    }
    const observed = await this.repository.upsertObservedItem({
      adminId: input.adminId,
      externalItemId: cleanId,
      title: detailRes.detail.title ?? `商品 ${cleanId}`,
      description: detailRes.detail.description,
      categoryId: detailRes.detail.categoryId,
      imageUrls: detailRes.detail.imageUrls ?? [],
      itemUrl: `https://www.goofish.com/item?id=${encodeURIComponent(cleanId)}`,
      currentPriceMinor: detailRes.detail.priceMinor ?? 0,
      status: detailRes.soldOrRemoved ? 'sold_or_removed' : 'active',
      wantCount: detailRes.detail.wantCount,
      browseCount: detailRes.detail.browseCount,
      sellerRef: detailRes.detail.seller?.sellerId,
      sellerNickname: detailRes.detail.seller?.nickname,
      sellerCity: detailRes.detail.seller?.city,
      sellerSoldCount: detailRes.detail.seller?.soldCount,
      sellerItemCount: detailRes.detail.seller?.itemCount,
      sellerGoodRemarkCount: detailRes.detail.seller?.goodRemarkCount,
      sellerBadRemarkCount: detailRes.detail.seller?.badRemarkCount,
      detailFetched: true,
    });
    const evaluation = await this.evaluator.evaluate({
      adminId: input.adminId,
      accountId: input.accountId,
      item: observed.item,
      customCriteria: input.customCriteria,
    });
    return { item: observed.item, evaluation };
  }

  async listInquireLogs(adminId: string, query?: { ruleId?: string; dealEventId?: string; limit?: number }): Promise<MarketInquireLogRecord[]> {
    return this.repository.listInquireLogs(adminId, query);
  }

  async inquireDeal(input: {
    adminId: string;
    dealId: string;
    accountId?: string;
    message?: string;
    triggerSource: MarketInquireTriggerSource;
    requestId: string;
    traceId: string;
  }): Promise<{ deal: MarketDealEventRecord; inquireLog: MarketInquireLogRecord; conversationId?: string }> {
    if (!UUID_RE.test(input.dealId)) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');
    const inquirePort = this.options.inquirePort;
    if (!inquirePort) {
      throw new ServiceError(503, 'MARKET_INQUIRE_NOT_CONFIGURED', '买方问询通道未配置');
    }
    const deal = await this.repository.getDealEvent(input.adminId, input.dealId);
    if (!deal || !deal.item) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');
    if (deal.actionStatus === 'inquired') {
      throw new ServiceError(409, 'MARKET_DEAL_ALREADY_INQUIRED', '该捡漏事件已发送过买方问询，避免重复打扰卖家');
    }
    if (deal.item.status === 'sold_or_removed') {
      throw new ServiceError(409, 'MARKET_ITEM_UNAVAILABLE', '该商品已售出或下架，无需发起问询');
    }
    const sellerRef = deal.item.sellerRef?.replace(/@goofish$/i, '').trim();
    if (!sellerRef) {
      throw new ServiceError(409, 'MARKET_INQUIRE_SELLER_MISSING', '商品未获取到卖家 ID，无法自动创建买方咨询会话');
    }

    const rule = await this.repository.getRule(input.adminId, deal.ruleId);
    const accountId = input.accountId?.trim() || rule?.monitorAccountId;
    if (!accountId) {
      throw new ServiceError(409, 'MARKET_ACCOUNT_MISSING', '请指定用于发送问询的闲鱼账号');
    }
    await this.assertAccountScope(input.adminId, accountId);

    const nowMs = Date.now();
    const dayAgoIso = new Date(nowMs - MARKET_INQUIRE_SELLER_COOLDOWN_MS).toISOString();

    // Guard 1: 24h per-seller cooldown across all rules and triggers
    const sellerRecentCount = await this.repository.countSentInquiriesSince({
      adminId: input.adminId,
      sellerRef,
      sinceIso: dayAgoIso,
    });
    if (sellerRecentCount > 0) {
      throw new ServiceError(409, 'MARKET_INQUIRE_SELLER_COOLDOWN', '近 24 小时内已向该卖家发起过买方问询，触发防打扰冷却');
    }

    // Guard 2: Daily quota checks (Beijing day start approximated via rolling 24h window)
    const accountDailyCount = await this.repository.countSentInquiriesSince({
      adminId: input.adminId,
      accountId,
      sinceIso: dayAgoIso,
    });
    if (accountDailyCount >= MARKET_INQUIRE_DAILY_ACCOUNT_MAX) {
      throw new ServiceError(429, 'MARKET_INQUIRE_DAILY_QUOTA_EXCEEDED', `该账号近 24 小时买方问询已达安全上限（${MARKET_INQUIRE_DAILY_ACCOUNT_MAX} 次）`);
    }
    if (input.triggerSource === 'auto_l2' && rule) {
      if (rule.inquireMaxPerDay <= 0) {
        throw new ServiceError(409, 'MARKET_INQUIRE_DAILY_QUOTA_EXCEEDED', '该规则自动询盘每日上限为 0');
      }
      const ruleDailyCount = await this.repository.countSentInquiriesSince({
        adminId: input.adminId,
        ruleId: rule.id,
        sinceIso: dayAgoIso,
      });
      if (ruleDailyCount >= rule.inquireMaxPerDay) {
        throw new ServiceError(429, 'MARKET_INQUIRE_DAILY_QUOTA_EXCEEDED', `该规则近 24 小时自动询盘已达上限（${rule.inquireMaxPerDay} 次）`);
      }
    }

    const messageText = renderInquireMessage(input.message ?? rule?.inquireTemplate, deal.item);
    if (messageText.length < 2 || messageText.length > 300) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '问询话术长度需在 2-300 字符之间');
    }

    try {
      const dispatch = await inquirePort.sendBuyerInquiry({
        adminId: input.adminId,
        accountId,
        externalItemId: deal.item.externalItemId,
        itemTitle: deal.item.title,
        itemImageUrl: deal.item.imageUrls[0],
        sellerRef,
        sellerNickname: deal.item.sellerNickname,
        messageText,
        requestId: input.requestId,
        traceId: input.traceId,
      });

      const inquireLog = await this.repository.createInquireLog({
        adminId: input.adminId,
        accountId,
        ruleId: rule?.id,
        dealEventId: deal.id,
        marketItemId: deal.item.id,
        externalItemId: deal.item.externalItemId,
        sellerRef,
        conversationId: dispatch.conversationId,
        externalConversationRef: dispatch.externalConversationRef,
        triggerSource: input.triggerSource,
        messageText,
        status: 'sent',
      });
      const updatedDeal = await this.repository.updateDealEvent(input.adminId, deal.id, {
        actionStatus: 'inquired',
        inquiredConversationId: dispatch.conversationId,
      });
      await this.recordAudit(input.adminId, 'market.deal.inquired', deal.id, input.requestId, input.traceId, {
        accountId,
        externalItemId: deal.item.externalItemId,
        sellerRef,
        conversationId: dispatch.conversationId,
        triggerSource: input.triggerSource,
      }, accountId);

      return { deal: updatedDeal ?? deal, inquireLog, conversationId: dispatch.conversationId };
    } catch (error) {
      const code = error instanceof ServiceError ? error.code : 'MARKET_INQUIRE_FAILED';
      const msg = error instanceof Error ? error.message.slice(0, 240) : '买方问询发送失败';
      await this.repository.createInquireLog({
        adminId: input.adminId,
        accountId,
        ruleId: rule?.id,
        dealEventId: deal.id,
        marketItemId: deal.item.id,
        externalItemId: deal.item.externalItemId,
        sellerRef,
        triggerSource: input.triggerSource,
        messageText,
        status: 'failed',
        errorCode: code,
        errorMessage: msg,
      });
      await this.repository.updateDealEvent(input.adminId, deal.id, { actionStatus: 'inquire_failed' });
      await this.recordAudit(input.adminId, 'market.deal.inquire_failed', deal.id, input.requestId, input.traceId, {
        accountId,
        externalItemId: deal.item.externalItemId,
        sellerRef,
        triggerSource: input.triggerSource,
        errorCode: code,
      }, accountId);
      throw error instanceof ServiceError ? error : new ServiceError(502, code, msg);
    }
  }

  async convertDealToProductDraft(input: {
    adminId: string;
    dealId: string;
    targetAccountId: string;
    priceMinor?: number;
    title?: string;
    requestId: string;
    traceId: string;
  }): Promise<{ deal: MarketDealEventRecord; product: ProductRecord; pricingReference: { suggestedPriceMinor: number; benchmark7d?: MarketPriceBenchmarkRecord; benchmark30d?: MarketPriceBenchmarkRecord } }> {
    if (!UUID_RE.test(input.dealId)) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');
    await this.assertAccountScope(input.adminId, input.targetAccountId);
    const deal = await this.repository.getDealEvent(input.adminId, input.dealId);
    if (!deal || !deal.item) throw new ServiceError(404, 'NOT_FOUND', 'deal event not found');

    const benchmarks = await this.repository.getBenchmarks(input.adminId, deal.ruleId);
    const benchmark7d = benchmarks.find((b) => b.windowDays === 7);
    const benchmark30d = benchmarks.find((b) => b.windowDays === 30);

    const autoSuggested = benchmark7d?.soldMedianMinor
      ?? benchmark7d?.activeMedianMinor
      ?? benchmark30d?.soldMedianMinor
      ?? benchmark30d?.activeMedianMinor
      ?? deal.benchmarkMedianMinor
      ?? deal.priceMinor;
    const defaultSuggestedPriceMinor = Math.max(deal.priceMinor, Math.round(autoSuggested));
    const finalPriceMinor = input.priceMinor !== undefined
      ? normalizeOptionalPriceMinor(input.priceMinor) ?? defaultSuggestedPriceMinor
      : defaultSuggestedPriceMinor;
    const estimatedSpreadMinor = finalPriceMinor - deal.priceMinor;
    const customTitle = input.title?.trim();

    const kbLines = [
      `来源参考商品：${deal.item.itemUrl}`,
      `捡漏参考买入价：¥${(deal.priceMinor / 100).toFixed(2)}`,
      `建议转售定价：¥${(finalPriceMinor / 100).toFixed(2)}${estimatedSpreadMinor > 0 ? `（预计毛差 +¥${(estimatedSpreadMinor / 100).toFixed(2)}）` : ''}`,
      benchmark7d?.activeMedianMinor
        ? `近7天行情：在售中位 ¥${(benchmark7d.activeMedianMinor / 100).toFixed(0)} / P25 ¥${((benchmark7d.activeP25Minor ?? benchmark7d.activeMedianMinor) / 100).toFixed(0)} / P10 ¥${((benchmark7d.activeP10Minor ?? benchmark7d.activeMedianMinor) / 100).toFixed(0)}${benchmark7d.soldMedianMinor ? ` / 近似成交中位 ¥${(benchmark7d.soldMedianMinor / 100).toFixed(0)}` : ''}（样本 ${benchmark7d.sampleCount}）`
        : deal.benchmarkMedianMinor ? `近7天市场中位价参考：¥${(deal.benchmarkMedianMinor / 100).toFixed(2)}` : undefined,
      benchmark30d?.activeMedianMinor
        ? `近30天行情：在售中位 ¥${(benchmark30d.activeMedianMinor / 100).toFixed(0)}${benchmark30d.soldMedianMinor ? ` / 近似成交中位 ¥${(benchmark30d.soldMedianMinor / 100).toFixed(0)}` : ''}（样本 ${benchmark30d.sampleCount}）`
        : undefined,
      deal.aiCondition ? `AI 识别成色：${deal.aiCondition}` : undefined,
      deal.aiSummary ? `AI 验货备注：${deal.aiSummary}` : undefined,
    ].filter(Boolean).join('\n');

    const product = await this.products.create({
      adminId: input.adminId,
      accountId: input.targetAccountId,
      title: (customTitle || deal.item.title).slice(0, 60),
      description: deal.item.description ?? deal.item.title,
      priceMinor: finalPriceMinor,
      knowledgeBase: kbLines,
      requestId: input.requestId,
      traceId: input.traceId,
    });

    const updated = await this.repository.updateDealEvent(input.adminId, deal.id, {
      actionStatus: 'converted_draft',
      convertedProductId: product.id,
    });

    return {
      deal: updated ?? deal,
      product,
      pricingReference: {
        suggestedPriceMinor: defaultSuggestedPriceMinor,
        benchmark7d,
        benchmark30d,
      },
    };
  }

  private async evaluateAndNotifyDeal(input: {
    rule: MarketWatchRuleRecord;
    accountId: string;
    item: MarketItemRecord;
    eventKind: 'new_low_price' | 'price_drop' | 'below_benchmark';
    benchmark7d?: MarketPriceBenchmarkRecord;
    discountPct?: number;
  }): Promise<{ created: boolean; notified: boolean; inquired: boolean }> {
    const { rule, accountId, item, eventKind, benchmark7d, discountPct } = input;
    const dedupeSignature = `${eventKind}:${item.currentPriceMinor}`;

    let aiStatus: MarketAiEvalStatus = 'skipped';
    let aiScore: number | undefined;
    let aiRealPriceMinor: number | undefined;
    let aiCondition: string | undefined;
    let aiRiskFlags: string[] = [];
    let aiSummary: string | undefined;

    if (rule.aiFilterEnabled) {
      const evalResult = await this.evaluator.evaluate({
        adminId: rule.adminId,
        accountId,
        item,
        rule,
        benchmark: benchmark7d,
      });
      aiStatus = evalResult.status;
      aiScore = evalResult.assessment?.score;
      aiRealPriceMinor = evalResult.assessment?.realPriceMinor;
      aiCondition = evalResult.assessment?.conditionGrade;
      aiRiskFlags = evalResult.assessment?.riskFlags ?? [];
      aiSummary = evalResult.assessment?.summary ?? evalResult.errorMessage;
    }

    const filteredOut = aiStatus === 'rejected';
    const { deal, deduplicated } = await this.repository.createDealEvent({
      adminId: rule.adminId,
      ruleId: rule.id,
      marketItemId: item.id,
      eventKind,
      priceMinor: item.currentPriceMinor,
      benchmarkMedianMinor: benchmark7d?.activeMedianMinor,
      discountPct,
      dedupeSignature,
      aiStatus,
      aiScore,
      aiRealPriceMinor,
      aiCondition,
      aiRiskFlags,
      aiSummary,
      actionStatus: filteredOut ? 'filtered_out' : 'notified',
    });

    if (deduplicated || filteredOut) {
      return { created: !deduplicated, notified: false, inquired: false };
    }

    const priceYuan = (item.currentPriceMinor / 100).toFixed(0);
    const discountLabel = discountPct && discountPct > 0 ? ` -${Math.round(discountPct)}%` : '';
    const prefix = eventKind === 'price_drop' ? '【盯盘降价】' : `【低价捡漏${discountLabel}】`;
    const scoreTag = aiScore !== undefined ? ` · AI ${aiScore}分` : '';
    const benchmarkLine = benchmark7d?.activeMedianMinor
      ? `近7天市场中位价：¥${(benchmark7d.activeMedianMinor / 100).toFixed(0)}（样本 ${benchmark7d.sampleCount}）`
      : `规则：${rule.name}`;
    const bodyLines = [
      `${benchmarkLine}`,
      aiCondition ? `AI 识别成色：${aiCondition}` : undefined,
      aiSummary ? `AI 避坑简评：${aiSummary}` : undefined,
      aiRiskFlags.length > 0 ? `风险提示：${aiRiskFlags.join('、')}` : undefined,
      item.sellerCity ? `地区：${item.sellerCity}` : undefined,
      `事件编号：#${deal.id.slice(0, 8)}（可在个人微信回复 Hermes 查历史价或进一步评估）`,
    ].filter(Boolean).join('\n');

    await this.notifications.publishEvent({
      adminId: rule.adminId,
      accountId,
      eventType: eventKind === 'price_drop' ? 'market.price_drop' : 'market.deal_found',
      severity: 'high',
      dedupeKey: `market:deal:${rule.id}:${item.externalItemId}:${item.currentPriceMinor}`,
      title: `${prefix}¥${priceYuan} · ${item.title.slice(0, 42)}${scoreTag}`,
      bodyMarkdown: bodyLines,
      payload: {
        dealId: deal.id,
        ruleId: rule.id,
        itemId: item.id,
        externalItemId: item.externalItemId,
        priceMinor: item.currentPriceMinor,
        benchmarkMedianMinor: benchmark7d?.activeMedianMinor,
        discountPct,
        aiScore,
        url: item.itemUrl,
        ...(item.imageUrls[0] ? { imageUrl: item.imageUrls[0] } : {}),
        ...(this.options.publicWebUrl ? { consoleUrl: `${this.options.publicWebUrl}/market` } : {}),
      },
    });

    let inquired = false;
    if (
      rule.actionMode === 'notify_and_inquire'
      && rule.inquireMaxPerDay > 0
      && this.options.inquirePort
      && item.sellerRef
      && (aiStatus === 'passed' || (!rule.aiFilterEnabled && aiStatus === 'skipped'))
    ) {
      try {
        await this.inquireDeal({
          adminId: rule.adminId,
          dealId: deal.id,
          accountId,
          message: rule.inquireTemplate,
          triggerSource: 'auto_l2',
          requestId: `market-auto-inquire:${deal.id}`,
          traceId: `market-auto-inquire:${deal.id}`,
        });
        inquired = true;
      } catch {
        // Auto-inquire cooldown/quota/transport failures must never suppress the WeChat notification.
      }
    }

    return { created: true, notified: true, inquired };
  }

  private async handleRunFailure(
    rule: MarketWatchRuleRecord,
    accountId: string,
    riskTriggered: boolean,
    errorCode: string,
    errorMessage: string | undefined,
    now: Date,
  ): Promise<RunRuleSummary> {
    const ranAt = now.toISOString();
    const failures = rule.consecutiveFailures + 1;
    const isSessionExpired = /SESSION_EXPIRED|ACCOUNT_EXPIRED|LOGIN_REQUIRED|COOKIE_EXPIRED|UNAUTHENTICATED|FAIL_SYS_SESSION_EXPIRED/i.test(
      `${errorCode} ${errorMessage ?? ''}`,
    );
    if (isSessionExpired) {
      const pauseReason = `账号登录态失效（${errorCode}），已自动暂停巡检规则保护主号`;
      await this.repository.pauseRulesForAccount(accountId, pauseReason);
      await this.repository.recordRuleRunResult(rule.id, {
        status: 'risk_cooldown',
        error: `${errorCode}${errorMessage ? `: ${errorMessage}` : ''}`,
        nextRunAt: computeNextMarketRunAt({ pollIntervalSeconds: Math.max(rule.pollIntervalSeconds, 3600), nightSlowdownEnabled: true, now }),
        consecutiveFailures: failures,
        ranAt,
      });
      const account = await this.store.getAccount(rule.adminId, accountId);
      const label = account?.displayName ?? account?.sellerRef ?? accountId;
      const hourBucket = now.toISOString().slice(0, 13);
      await this.notifications.publishEvent({
        adminId: rule.adminId,
        accountId,
        eventType: 'account.risk',
        severity: 'critical',
        dedupeKey: `market:session-expired:${accountId}:${hourBucket}`,
        title: `【选品巡检已自动暂停】${label} 登录态失效`,
        bodyMarkdown: `巡检账号返回登录态失效（${errorCode}${errorMessage ? `: ${errorMessage}` : ''}），系统已自动暂停该账号名下全部盯盘规则以避免无效重试，请前往账号管理重新扫码登录后手动重新启用规则。`,
        payload: {
          accountId,
          pausedRules: true,
          errorCode,
          ...(this.options.publicWebUrl ? { url: `${this.options.publicWebUrl}/accounts` } : {}),
        },
      }).catch(() => undefined);
      return {
        ruleId: rule.id,
        status: 'risk_cooldown',
        scannedCount: 0,
        snapshotsWritten: 0,
        detailsFetched: 0,
        dealsCreated: 0,
        notifiedCount: 0,
        error: errorCode,
        nextRunAt: computeNextMarketRunAt({ pollIntervalSeconds: Math.max(rule.pollIntervalSeconds, 3600), nightSlowdownEnabled: true, now }),
      };
    }
    if (riskTriggered) {
      const cooldown = await this.applyRiskCooldown(rule.adminId, accountId, failures, `${errorCode}: ${errorMessage ?? '风控触发'}`);
      await this.repository.recordRuleRunResult(rule.id, {
        status: 'risk_cooldown',
        error: `${errorCode}${errorMessage ? `: ${errorMessage}` : ''}`,
        nextRunAt: cooldown.cooldownUntil,
        consecutiveFailures: failures,
        ranAt,
      });
      return {
        ruleId: rule.id,
        status: 'risk_cooldown',
        scannedCount: 0,
        snapshotsWritten: 0,
        detailsFetched: 0,
        dealsCreated: 0,
        notifiedCount: 0,
        error: errorCode,
        nextRunAt: cooldown.cooldownUntil,
      };
    }

    const nextRunAt = computeNextMarketRunAt({ pollIntervalSeconds: rule.pollIntervalSeconds, nightSlowdownEnabled: rule.nightSlowdownEnabled, now });
    await this.repository.recordRuleRunResult(rule.id, {
      status: 'failed',
      error: `${errorCode}${errorMessage ? `: ${errorMessage}` : ''}`,
      nextRunAt,
      consecutiveFailures: failures,
      ranAt,
    });
    return {
      ruleId: rule.id,
      status: 'failed',
      scannedCount: 0,
      snapshotsWritten: 0,
      detailsFetched: 0,
      dealsCreated: 0,
      notifiedCount: 0,
      error: errorCode,
      nextRunAt,
    };
  }

  private async applyRiskCooldown(adminId: string, accountId: string, consecutiveFailures: number, reason: string) {
    const cooldown = computeRiskCooldown(consecutiveFailures);
    await this.repository.updateAccountPolicy(accountId, { marketCooldownUntil: cooldown.cooldownUntil });
    if (cooldown.shouldPauseRules) {
      await this.repository.pauseRulesForAccount(accountId, `连续风控已自动暂停：${reason}`);
    }
    const account = await this.store.getAccount(adminId, accountId);
    const label = account?.displayName ?? account?.sellerRef ?? accountId;
    const hourBucket = new Date().toISOString().slice(0, 13);
    await this.notifications.publishEvent({
      adminId,
      accountId,
      eventType: 'account.risk',
      severity: 'critical',
      dedupeKey: `market:risk:${accountId}:${hourBucket}`,
      title: `【选品巡检已熔断】${label} 触发闲鱼风控`,
      bodyMarkdown: `巡检账号触发风控信号（${reason}），已自动进入 ${cooldown.minutes} 分钟冷却${cooldown.shouldPauseRules ? '并暂停该账号全部监控规则' : ''}，不会硬撞重试。`,
      payload: {
        accountId,
        cooldownUntil: cooldown.cooldownUntil,
        pausedRules: cooldown.shouldPauseRules,
        ...(this.options.publicWebUrl ? { url: `${this.options.publicWebUrl}/market` } : {}),
      },
    }).catch(() => undefined);
    return cooldown;
  }

  private async assertAccountScope(adminId: string, accountId: string): Promise<void> {
    if (!UUID_RE.test(accountId)) throw new ServiceError(422, 'VALIDATION_FAILED', 'invalid accountId');
    if (!(await this.store.hasAccountScope(adminId, accountId))) {
      throw new ServiceError(403, 'FORBIDDEN', 'account scope required');
    }
  }

  private async requireScanEnabledAccount(adminId: string, accountId: string): Promise<AccountMarketPolicy> {
    await this.assertAccountScope(adminId, accountId);
    const policy = await this.repository.getAccountPolicy(accountId);
    if (!policy.allowMarketScan) {
      throw new ServiceError(409, 'MARKET_ACCOUNT_SCAN_DISABLED', '该账号尚未开启低频选品巡检权限，请先在「选品与盯盘」或账号策略中开启');
    }
    return policy;
  }

  private async requireReadyScanAccount(adminId: string, accountId: string): Promise<AccountMarketPolicy> {
    const policy = await this.requireScanEnabledAccount(adminId, accountId);
    if (policy.marketCooldownUntil && Date.parse(policy.marketCooldownUntil) > Date.now()) {
      throw new ServiceError(429, 'MARKET_ACCOUNT_COOLDOWN', `该巡检账号正处于风控冷却期（至 ${policy.marketCooldownUntil}）`, {
        cooldownUntil: policy.marketCooldownUntil,
      });
    }
    return policy;
  }

  private async recordAudit(actorId: string, action: string, targetRef: string, requestId: string, traceId: string, payload: unknown, accountId?: string): Promise<void> {
    await this.store.recordAudit({
      id: createId(),
      actorType: 'admin',
      actorId,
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

export function extractXianyuItemId(raw: string): string | undefined {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return undefined;
  if (/^\d{6,24}$/.test(trimmed)) return trimmed;
  const queryMatch = /[?&]id=(\d{6,24})/i.exec(trimmed);
  if (queryMatch) return queryMatch[1];
  const pathMatch = /\/item\/(\d{6,24})/i.exec(trimmed);
  if (pathMatch) return pathMatch[1];
  return undefined;
}

function normalizeRuleType(value: string): MarketWatchRuleType {
  if (value === 'keyword_search' || value === 'item_watch') return value;
  throw new ServiceError(422, 'VALIDATION_FAILED', 'ruleType must be keyword_search or item_watch');
}

function normalizeText(value: string, label: string, min: number, max: number): string {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length < min || trimmed.length > max) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${label}长度需在 ${min}-${max} 个字符之间`);
  }
  return trimmed;
}

function normalizeKeywords(values: string[] | undefined): string[] {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map((v) => String(v).trim()).filter(Boolean))].slice(0, 30);
}

function normalizeOptionalPriceMinor(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '价格（分）必须为 0 到 100000000 之间的整数');
  }
  return n;
}

function normalizePollInterval(value: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < MARKET_MIN_POLL_INTERVAL_SECONDS || n > 86_400) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `巡检间隔需在 ${MARKET_MIN_POLL_INTERVAL_SECONDS} 秒（3分钟）到 86400 秒之间`);
  }
  return n;
}

function normalizeAiMinScore(value: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'AI 最低推荐分需为 0-100 的整数');
  }
  return n;
}

function normalizeDiscountPct(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n >= 95) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '折价阈值需在 0 到 95 之间');
  }
  return Number(n.toFixed(2));
}

function normalizeInquireLimit(value: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 20) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '每日问询上限需为 0-20 的整数');
  }
  return n;
}

function renderInquireMessage(template: string | undefined, item: Pick<MarketItemRecord, 'title' | 'currentPriceMinor'>): string {
  const base = (template?.trim() || MARKET_DEFAULT_INQUIRE_TEMPLATE).slice(0, 300);
  const priceYuan = (item.currentPriceMinor / 100).toFixed(item.currentPriceMinor % 100 === 0 ? 0 : 2);
  return base
    .replaceAll('{{title}}', item.title.slice(0, 40))
    .replaceAll('{{price}}', `¥${priceYuan}`)
    .trim();
}
