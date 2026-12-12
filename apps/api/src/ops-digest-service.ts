import type { Store } from './domain.js';
import type { MarketRepository } from './market-repository.js';
import type { NotificationService } from './notification-service.js';
import type { OpsRepository } from './ops-repository.js';
import {
  DIGEST_CADENCES,
  computeNextDigestRunAt,
  renderDigestMarkdown,
  type CouponStockAlertRuleRecord,
  type CouponStockStatusItem,
  type DigestCadence,
  type DigestRunRecord,
  type DigestScheduleRecord,
  type OpsBusinessProfitDigestSnippet,
  type OpsBusinessSummary,
  type StalePhysicalProductItem,
} from './ops-digest-domain.js';
import type { OpsDigestRepository } from './ops-digest-repository.js';
import { createId, digestJson } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type OpsDigestProfitProvider = (input: {
  adminId: string;
  accountIds?: string[];
  windowStart: string;
  windowEnd: string;
}) => Promise<OpsBusinessProfitDigestSnippet | undefined>;

export class OpsDigestAndStockService {
  private profitProvider?: OpsDigestProfitProvider;

  constructor(
    private readonly repository: OpsDigestRepository,
    private readonly opsRepository: OpsRepository,
    private readonly store: Store,
    private readonly marketRepository?: MarketRepository,
    private readonly notifications?: NotificationService,
  ) {}

  setProfitProvider(provider: OpsDigestProfitProvider): void {
    this.profitProvider = provider;
  }

  async listSchedules(adminId: string): Promise<DigestScheduleRecord[]> {
    return this.repository.listSchedules(adminId);
  }

  async getSchedule(adminId: string, scheduleId: string): Promise<DigestScheduleRecord | undefined> {
    if (!UUID_RE.test(scheduleId)) return undefined;
    return this.repository.getSchedule(adminId, scheduleId);
  }

  async createSchedule(input: {
    adminId: string;
    name: string;
    enabled?: boolean;
    cadence?: string;
    sendHour?: number;
    sendMinute?: number;
    weekday?: number;
    timezone?: string;
    accountIds?: string[];
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    requestId: string;
    traceId: string;
  }): Promise<DigestScheduleRecord> {
    const name = input.name.trim();
    if (!name || name.length > 100) throw new ServiceError(422, 'VALIDATION_FAILED', '简报名称必填且不超过 100 字符');
    const cadence = normalizeCadence(input.cadence ?? 'daily');
    const sendHour = validateIntRange(input.sendHour ?? 21, 0, 23, 'sendHour');
    const sendMinute = validateIntRange(input.sendMinute ?? 30, 0, 59, 'sendMinute');
    const weekday = cadence === 'weekly' ? validateIntRange(input.weekday ?? 1, 0, 6, 'weekday') : undefined;
    const timezone = validateTimezone(input.timezone ?? 'Asia/Shanghai');
    const staleDaysThreshold = validateIntRange(input.staleDaysThreshold ?? 14, 1, 365, 'staleDaysThreshold');
    const lowStockThreshold = validateIntRange(input.lowStockThreshold ?? 5, 0, 10000, 'lowStockThreshold');
    const accountIds = await this.validateAccountIds(input.adminId, input.accountIds);
    const enabled = input.enabled ?? true;
    const nextRunAt = enabled
      ? computeNextDigestRunAt({ cadence, sendHour, sendMinute, weekday, timezone })
      : undefined;

    const created = await this.repository.createSchedule({
      adminId: input.adminId,
      name,
      enabled,
      cadence,
      sendHour,
      sendMinute,
      weekday,
      timezone,
      accountIds,
      staleDaysThreshold,
      lowStockThreshold,
      nextRunAt,
    });
    await this.recordAudit(input.adminId, 'ops.digest_schedule.created', created.id, input.requestId, input.traceId, {
      cadence,
      sendHour,
      sendMinute,
      enabled,
    });
    return created;
  }

  async updateSchedule(input: {
    adminId: string;
    scheduleId: string;
    name?: string;
    enabled?: boolean;
    cadence?: string;
    sendHour?: number;
    sendMinute?: number;
    weekday?: number | null;
    timezone?: string;
    accountIds?: string[] | null;
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    requestId: string;
    traceId: string;
  }): Promise<DigestScheduleRecord> {
    if (!UUID_RE.test(input.scheduleId)) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
    const existing = await this.repository.getSchedule(input.adminId, input.scheduleId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');

    const name = input.name !== undefined ? input.name.trim() : existing.name;
    if (!name || name.length > 100) throw new ServiceError(422, 'VALIDATION_FAILED', '简报名称必填且不超过 100 字符');
    const cadence = input.cadence !== undefined ? normalizeCadence(input.cadence) : existing.cadence;
    const sendHour = input.sendHour !== undefined ? validateIntRange(input.sendHour, 0, 23, 'sendHour') : existing.sendHour;
    const sendMinute = input.sendMinute !== undefined ? validateIntRange(input.sendMinute, 0, 59, 'sendMinute') : existing.sendMinute;
    const weekday = cadence === 'weekly'
      ? validateIntRange(input.weekday ?? existing.weekday ?? 1, 0, 6, 'weekday')
      : null;
    const timezone = input.timezone !== undefined ? validateTimezone(input.timezone) : existing.timezone;
    const staleDaysThreshold = input.staleDaysThreshold !== undefined
      ? validateIntRange(input.staleDaysThreshold, 1, 365, 'staleDaysThreshold')
      : existing.staleDaysThreshold;
    const lowStockThreshold = input.lowStockThreshold !== undefined
      ? validateIntRange(input.lowStockThreshold, 0, 10000, 'lowStockThreshold')
      : existing.lowStockThreshold;
    const accountIds = input.accountIds === null
      ? null
      : input.accountIds !== undefined
        ? (await this.validateAccountIds(input.adminId, input.accountIds) ?? null)
        : undefined;
    const enabled = input.enabled ?? existing.enabled;
    const nextRunAt = enabled
      ? computeNextDigestRunAt({ cadence, sendHour, sendMinute, weekday: weekday ?? undefined, timezone })
      : null;

    const updated = await this.repository.updateSchedule(input.adminId, input.scheduleId, {
      name,
      enabled,
      cadence,
      sendHour,
      sendMinute,
      weekday,
      timezone,
      accountIds,
      staleDaysThreshold,
      lowStockThreshold,
      nextRunAt,
    });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
    await this.recordAudit(input.adminId, 'ops.digest_schedule.updated', updated.id, input.requestId, input.traceId, {
      cadence,
      sendHour,
      sendMinute,
      enabled,
    });
    return updated;
  }

  async deleteSchedule(adminId: string, scheduleId: string, requestId: string, traceId: string): Promise<{ deleted: true; id: string }> {
    if (!UUID_RE.test(scheduleId)) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
    const deleted = await this.repository.deleteSchedule(adminId, scheduleId);
    if (!deleted) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
    await this.recordAudit(adminId, 'ops.digest_schedule.deleted', scheduleId, requestId, traceId, {});
    return { deleted: true, id: scheduleId };
  }

  async listDigestRuns(adminId: string, limit = 20): Promise<DigestRunRecord[]> {
    return this.repository.listDigestRuns(adminId, limit);
  }

  async buildBusinessSummary(input: {
    adminId: string;
    accountIds?: string[];
    windowHours?: number;
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    nowMs?: number;
  }): Promise<OpsBusinessSummary> {
    const nowMs = input.nowMs ?? Date.now();
    const windowHours = Math.max(1, Math.min(720, Math.trunc(input.windowHours ?? 24)));
    const windowStartMs = nowMs - windowHours * 3_600_000;
    const windowStart = new Date(windowStartMs).toISOString();
    const windowEnd = new Date(nowMs).toISOString();
    const staleDaysThreshold = Math.max(1, Math.min(365, Math.trunc(input.staleDaysThreshold ?? 14)));
    const defaultLowStockThreshold = Math.max(0, Math.min(10_000, Math.trunc(input.lowStockThreshold ?? 5)));

    const allAccounts = (await this.store.listAccounts(input.adminId)).items;
    const allowedSet = input.accountIds?.length ? new Set(input.accountIds) : undefined;
    const accounts = allAccounts.filter((acc) => !allowedSet || allowedSet.has(acc.id));
    const accountNameById = new Map(accounts.map((acc) => [acc.id, acc.displayName]));

    const pricingPolicies = await this.opsRepository.listProductPricingPolicies(input.adminId);
    const kindByProductId = new Map(pricingPolicies.map((p) => [p.productId, p.goodsKind]));

    let totalCount = 0;
    let paidCount = 0;
    let refundCount = 0;
    let paidRevenueMinor = 0;
    let physicalCount = 0;
    let physicalRevenueMinor = 0;
    let virtualCount = 0;
    let virtualRevenueMinor = 0;
    let pendingHandoffConversations = 0;

    const recentSoldProductIds = new Set<string>();
    const stalePhysicalProducts: StalePhysicalProductItem[] = [];

    for (const account of accounts) {
      // Orders in window
      const orderPage = await this.store.listOrders(input.adminId, { accountId: account.id, page: 1, pageSize: 500 });
      for (const order of orderPage.items) {
        const orderMs = Date.parse(order.createdAt);
        if (order.productId && Number.isFinite(orderMs) && orderMs >= nowMs - staleDaysThreshold * 86_400_000 && order.paymentStatus === 'paid') {
          recentSoldProductIds.add(order.productId);
        }
        if (!Number.isFinite(orderMs) || orderMs < windowStartMs || orderMs > nowMs) continue;
        totalCount += 1;
        if (order.afterSalesStatus !== 'none' || order.orderStatus === 'cancelled') refundCount += 1;
        if (order.paymentStatus === 'paid') {
          paidCount += 1;
          paidRevenueMinor += order.amountMinor;
          const explicitKind = order.productId ? kindByProductId.get(order.productId) : undefined;
          const inferredKind = explicitKind ?? (order.deliveryType === 'coupon_only' ? 'virtual' : 'physical');
          if (inferredKind === 'virtual') {
            virtualCount += 1;
            virtualRevenueMinor += order.amountMinor;
          } else {
            physicalCount += 1;
            physicalRevenueMinor += order.amountMinor;
          }
        }
      }

      // Pending human handoff conversations
      const convPage = await this.store.listConversations(input.adminId, { accountId: account.id, limit: 200 });
      for (const conv of convPage.items) {
        if (conv.handlingMode === 'human' && conv.unreadCount > 0) pendingHandoffConversations += 1;
      }

      // Stale physical listings
      const products = (await this.store.listProducts(input.adminId, { accountId: account.id, status: 'published', page: 1, pageSize: 200 })).items;
      for (const product of products) {
        const kind = kindByProductId.get(product.id) ?? 'physical';
        if (kind !== 'physical') continue;
        if (recentSoldProductIds.has(product.id)) continue;
        const createdMs = Date.parse(product.createdAt);
        if (!Number.isFinite(createdMs)) continue;
        const ageDays = Math.floor((nowMs - createdMs) / 86_400_000);
        if (ageDays >= staleDaysThreshold) {
          stalePhysicalProducts.push({
            productId: product.id,
            accountId: account.id,
            accountName: accountNameById.get(account.id) ?? account.displayName ?? account.id,
            title: product.title,
            priceMinor: product.priceMinor,
            ageDays,
          });
        }
      }
    }

    stalePhysicalProducts.sort((a, b) => b.ageDays - a.ageDays);

    // Buyer risk stats
    const riskEntries = await this.opsRepository.listBuyerRiskEntries(input.adminId, { limit: 200 });
    const buyerRiskEntryCount = riskEntries.length;
    const buyerRiskTotalHits = riskEntries.reduce((sum, item) => sum + item.hitCount, 0);

    // Virtual coupon stock statuses
    const allStockStatuses = await this.listCouponStockStatuses(input.adminId, {
      accountIds: accounts.map((a) => a.id),
      defaultLowStockThreshold,
      nowMs,
    });
    const lowStockBatches = allStockStatuses.filter((item) => item.isLowStock);

    // Market summary
    const marketRules = this.marketRepository ? await this.marketRepository.listRules(input.adminId, { enabled: true }) : [];
    const marketDeals = this.marketRepository
      ? await this.marketRepository.listDealEvents(input.adminId, { since: windowStart, limit: 50 })
      : [];
    const topDeals = marketDeals
      .slice()
      .sort((a, b) => (b.discountPct ?? 0) - (a.discountPct ?? 0))
      .slice(0, 5)
      .map((deal) => ({
        dealId: deal.id,
        title: deal.marketItemId,
        priceMinor: deal.priceMinor,
        discountPct: deal.discountPct,
        aiScore: deal.aiScore,
      }));

    // Optional profit digest snippet (wired by VS-7)
    const profit = this.profitProvider
      ? await this.profitProvider({ adminId: input.adminId, accountIds: input.accountIds, windowStart, windowEnd }).catch(() => undefined)
      : undefined;

    return {
      windowStart,
      windowEnd,
      windowHours,
      accountCount: accounts.length,
      orders: {
        totalCount,
        paidCount,
        refundCount,
        paidRevenueMinor,
        physicalCount,
        physicalRevenueMinor,
        virtualCount,
        virtualRevenueMinor,
      },
      customerService: {
        pendingHandoffConversations,
        buyerRiskEntryCount,
        buyerRiskTotalHits,
      },
      lowStockBatches,
      stalePhysicalProducts: stalePhysicalProducts.slice(0, 20),
      market: {
        activeRules: marketRules.length,
        dealsInWindow: marketDeals.length,
        topDeals,
      },
      profit,
    };
  }

  async previewDigest(input: {
    adminId: string;
    accountIds?: string[];
    windowHours?: number;
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    title?: string;
  }): Promise<{ summary: OpsBusinessSummary; markdownBody: string }> {
    const summary = await this.buildBusinessSummary(input);
    const markdownBody = renderDigestMarkdown(summary, input.title ?? 'FishAgent 经营日报预览');
    return { summary, markdownBody };
  }

  async sendDigestNow(input: {
    adminId: string;
    scheduleId?: string;
    windowHours?: number;
    accountIds?: string[];
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    requestId: string;
    traceId: string;
    nowMs?: number;
  }): Promise<DigestRunRecord> {
    let schedule: DigestScheduleRecord | undefined;
    if (input.scheduleId) {
      if (!UUID_RE.test(input.scheduleId)) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
      schedule = await this.repository.getSchedule(input.adminId, input.scheduleId);
      if (!schedule) throw new ServiceError(404, 'NOT_FOUND', '简报日程不存在');
    }

    const windowHours = input.windowHours ?? (schedule?.cadence === 'weekly' ? 168 : 24);
    const summary = await this.buildBusinessSummary({
      adminId: input.adminId,
      accountIds: input.accountIds ?? schedule?.accountIds,
      windowHours,
      staleDaysThreshold: input.staleDaysThreshold ?? schedule?.staleDaysThreshold ?? 14,
      lowStockThreshold: input.lowStockThreshold ?? schedule?.lowStockThreshold ?? 5,
      nowMs: input.nowMs,
    });
    const title = schedule?.name ?? (windowHours >= 168 ? 'FishAgent 经营周报' : 'FishAgent 经营日报');
    const markdownBody = renderDigestMarkdown(summary, title);

    let deliveryCount = 0;
    if (this.notifications) {
      const bucket = new Date(input.nowMs ?? Date.now()).toISOString().slice(0, 16);
      const published = await this.notifications.publishEvent({
        adminId: input.adminId,
        eventType: 'ops.daily_digest',
        severity: summary.lowStockBatches.length > 0 ? 'warning' : 'info',
        dedupeKey: `ops_digest:${schedule?.id ?? 'manual'}:${bucket}`,
        title: `【${title}】成交 ${summary.orders.paidCount} 单 ¥${(summary.orders.paidRevenueMinor / 100).toFixed(2)}${summary.lowStockBatches.length > 0 ? ` · ${summary.lowStockBatches.length} 个卡密低库存` : ''}`,
        bodyMarkdown: markdownBody,
        payload: {
          scheduleId: schedule?.id ?? null,
          windowStart: summary.windowStart,
          windowEnd: summary.windowEnd,
          paidCount: summary.orders.paidCount,
          paidRevenueMinor: summary.orders.paidRevenueMinor,
          lowStockCount: summary.lowStockBatches.length,
        },
      });
      deliveryCount = published.enqueued;
    }

    const run = await this.repository.createDigestRun({
      adminId: input.adminId,
      scheduleId: schedule?.id,
      windowStart: summary.windowStart,
      windowEnd: summary.windowEnd,
      summary,
      markdownBody,
      deliveryCount,
    });

    if (schedule) {
      const nowMs = input.nowMs ?? Date.now();
      await this.repository.updateSchedule(input.adminId, schedule.id, {
        lastSentAt: new Date(nowMs).toISOString(),
        nextRunAt: schedule.enabled ? computeNextDigestRunAt(schedule, nowMs) : null,
      });
    }

    await this.recordAudit(input.adminId, 'ops.digest.sent', run.id, input.requestId, input.traceId, {
      scheduleId: schedule?.id ?? null,
      deliveryCount,
      paidCount: summary.orders.paidCount,
    });
    return run;
  }

  async getCouponStockAlertRule(adminId: string, batchId: string): Promise<CouponStockAlertRuleRecord> {
    if (!batchId.trim()) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const batch = await this.store.getCouponBatch(adminId, batchId.trim());
    if (!batch) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const existing = await this.repository.getCouponStockAlertRule(adminId, batch.id);
    return existing ?? {
      batchId: batch.id,
      adminId,
      accountId: batch.accountId,
      enabled: true,
      lowStockThreshold: 5,
      lowDaysThreshold: 3,
      cooldownHours: 12,
      updatedAt: batch.updatedAt,
    };
  }

  async upsertCouponStockAlertRule(input: {
    adminId: string;
    batchId: string;
    enabled?: boolean;
    lowStockThreshold?: number;
    lowDaysThreshold?: number;
    cooldownHours?: number;
    requestId: string;
    traceId: string;
  }): Promise<CouponStockAlertRuleRecord> {
    if (!input.batchId.trim()) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');
    const batch = await this.store.getCouponBatch(input.adminId, input.batchId.trim());
    if (!batch) throw new ServiceError(404, 'NOT_FOUND', '卡密批次不存在');

    const existing = await this.repository.getCouponStockAlertRule(input.adminId, batch.id);
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const lowStockThreshold = validateIntRange(input.lowStockThreshold ?? existing?.lowStockThreshold ?? 5, 0, 10_000, 'lowStockThreshold');
    const lowDaysThreshold = validateIntRange(input.lowDaysThreshold ?? existing?.lowDaysThreshold ?? 3, 0, 90, 'lowDaysThreshold');
    const cooldownHours = validateIntRange(input.cooldownHours ?? existing?.cooldownHours ?? 12, 1, 168, 'cooldownHours');

    const saved = await this.repository.upsertCouponStockAlertRule({
      batchId: batch.id,
      adminId: input.adminId,
      accountId: batch.accountId,
      enabled,
      lowStockThreshold,
      lowDaysThreshold,
      cooldownHours,
    });
    await this.recordAudit(input.adminId, 'ops.coupon_stock_alert.updated', batch.id, input.requestId, input.traceId, {
      enabled,
      lowStockThreshold,
      lowDaysThreshold,
      cooldownHours,
    });
    return saved;
  }

  async listCouponStockStatuses(adminId: string, options: {
    accountIds?: string[];
    defaultLowStockThreshold?: number;
    defaultLowDaysThreshold?: number;
    nowMs?: number;
  } = {}): Promise<CouponStockStatusItem[]> {
    const nowMs = options.nowMs ?? Date.now();
    const sevenDaysAgoMs = nowMs - 7 * 86_400_000;
    const defaultThreshold = options.defaultLowStockThreshold ?? 5;
    const defaultDaysThreshold = options.defaultLowDaysThreshold ?? 3;

    const allAccounts = (await this.store.listAccounts(adminId)).items;
    const allowedSet = options.accountIds?.length ? new Set(options.accountIds) : undefined;
    const accounts = allAccounts.filter((a) => !allowedSet || allowedSet.has(a.id));
    const accountNameById = new Map(accounts.map((a) => [a.id, a.displayName]));

    const rules = await this.repository.listCouponStockAlertRules(adminId);
    const ruleByBatch = new Map(rules.map((r) => [r.batchId, r]));

    const results: CouponStockStatusItem[] = [];
    for (const account of accounts) {
      const batches = (await this.store.listCouponBatches(adminId, { accountId: account.id, page: 1, pageSize: 200 })).items;
      for (const batch of batches) {
        if (batch.status === 'voided' || batch.status === 'closed') continue;
        // Hydrate full batch with items when possible so 7d burn rate & exact available counts are accurate
        const hydrated = await this.store.getCouponBatch(adminId, batch.id).catch(() => undefined) ?? batch;
        const items = hydrated.items ?? [];
        const availableCount = items.length > 0
          ? items.filter((item) => item.status === 'available').length
          : (hydrated.availableCount ?? hydrated.totalCount ?? 0);
        const totalCount = items.length > 0 ? items.length : (hydrated.totalCount ?? availableCount);
        const consumedLast7d = items.filter((item) => {
          if (item.status !== 'consumed' || !item.consumedAt) return false;
          const ms = Date.parse(item.consumedAt);
          return Number.isFinite(ms) && ms >= sevenDaysAgoMs && ms <= nowMs;
        }).length;
        const dailyBurnRate = Number((consumedLast7d / 7).toFixed(2));
        const estimatedDaysLeft = dailyBurnRate > 0 ? Number((availableCount / dailyBurnRate).toFixed(1)) : undefined;

        const rule = ruleByBatch.get(batch.id);
        const alertEnabled = rule ? rule.enabled : true;
        const lowStockThreshold = rule?.lowStockThreshold ?? defaultThreshold;
        const lowDaysThreshold = rule?.lowDaysThreshold ?? defaultDaysThreshold;

        let isLowStock = false;
        let alertReason: string | undefined;
        if (alertEnabled) {
          if (availableCount === 0) {
            isLowStock = true;
            alertReason = '卡密库存已耗尽（0 张）';
          } else if (availableCount <= lowStockThreshold) {
            isLowStock = true;
            alertReason = `剩余 ${availableCount} 张 ≤ 预警水位 ${lowStockThreshold} 张`;
          } else if (estimatedDaysLeft !== undefined && lowDaysThreshold > 0 && estimatedDaysLeft <= lowDaysThreshold) {
            isLowStock = true;
            alertReason = `按近7日消耗预计仅够售 ${estimatedDaysLeft} 天（≤ ${lowDaysThreshold} 天）`;
          }
        }

        results.push({
          batchId: batch.id,
          accountId: account.id,
          accountName: accountNameById.get(account.id) ?? account.displayName ?? account.id,
          label: batch.label?.trim() || batch.purpose || batch.id.slice(0, 8),
          status: batch.status,
          availableCount,
          totalCount,
          consumedLast7d,
          dailyBurnRate,
          estimatedDaysLeft,
          lowStockThreshold,
          lowDaysThreshold,
          alertEnabled,
          isLowStock,
          alertReason,
          lastAlertedAt: rule?.lastAlertedAt,
        });
      }
    }

    return results.sort((a, b) => Number(b.isLowStock) - Number(a.isLowStock) || a.availableCount - b.availableCount);
  }

  async checkAndNotifyLowStock(input: {
    adminId: string;
    accountId?: string;
    accountIds?: string[];
    nowMs?: number;
  }): Promise<{ checked: number; alerted: number; lowStockBatches: CouponStockStatusItem[] }> {
    const nowMs = input.nowMs ?? Date.now();
    const statuses = await this.listCouponStockStatuses(input.adminId, {
      accountIds: input.accountId ? [input.accountId] : input.accountIds,
      nowMs,
    });
    const rules = await this.repository.listCouponStockAlertRules(input.adminId);
    const ruleByBatch = new Map(rules.map((r) => [r.batchId, r]));

    let alerted = 0;
    const lowStockBatches = statuses.filter((s) => s.isLowStock);

    for (const item of lowStockBatches) {
      const rule = ruleByBatch.get(item.batchId);
      const cooldownMs = (rule?.cooldownHours ?? 12) * 3_600_000;
      const lastAlertMs = rule?.lastAlertedAt ? Date.parse(rule.lastAlertedAt) : Number.NaN;
      if (Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < cooldownMs) continue;

      // Persist rule row if it was using defaults so cooldown is tracked cleanly
      if (!rule) {
        await this.repository.upsertCouponStockAlertRule({
          batchId: item.batchId,
          adminId: input.adminId,
          accountId: item.accountId,
          enabled: true,
          lowStockThreshold: item.lowStockThreshold,
          lowDaysThreshold: item.lowDaysThreshold,
          cooldownHours: 12,
        });
      }

      if (this.notifications) {
        const hourBucket = new Date(nowMs).toISOString().slice(0, 13);
        const res = await this.notifications.publishEvent({
          adminId: input.adminId,
          accountId: item.accountId,
          eventType: 'coupon.low_stock',
          severity: item.availableCount === 0 ? 'critical' : 'high',
          dedupeKey: `coupon_low_stock:${item.batchId}:${hourBucket}`,
          title: `【卡密低库存】${item.label} 仅剩 ${item.availableCount} 张`,
          bodyMarkdown: [
            `- 所属账号：${item.accountName}`,
            `- 卡密批次：${item.label}`,
            `- 当前可用：${item.availableCount} / ${item.totalCount} 张`,
            `- 近 7 日消耗：${item.consumedLast7d} 张（日均 ${item.dailyBurnRate} 张${item.estimatedDaysLeft !== undefined ? `，预计可售 ${item.estimatedDaysLeft} 天` : ''}）`,
            `- 告警原因：${item.alertReason ?? '低于库存阈值'}`,
          ].join('\n'),
          payload: {
            batchId: item.batchId,
            accountId: item.accountId,
            availableCount: item.availableCount,
            totalCount: item.totalCount,
            estimatedDaysLeft: item.estimatedDaysLeft ?? null,
          },
        });
        if (res.enqueued > 0) alerted += 1;
      }
      await this.repository.markStockAlertSent(item.batchId, new Date(nowMs).toISOString());
    }

    return { checked: statuses.length, alerted, lowStockBatches };
  }

  async runDueSchedulesOnce(nowMs = Date.now()): Promise<{ processed: number; sent: number }> {
    const due = await this.repository.listDueSchedules(20, new Date(nowMs).toISOString());
    let sent = 0;
    for (const schedule of due) {
      await this.sendDigestNow({
        adminId: schedule.adminId,
        scheduleId: schedule.id,
        requestId: `digest_worker_${createId()}`,
        traceId: `digest_worker_${createId()}`,
        nowMs,
      });
      sent += 1;
    }
    return { processed: due.length, sent };
  }

  async sweepAllStockAlertsOnce(nowMs = Date.now()): Promise<{ adminsChecked: number; alerted: number }> {
    const enabledRules = await this.repository.listAllEnabledStockAlertRules(500);
    const adminIds = [...new Set(enabledRules.map((r) => r.adminId))];
    let alerted = 0;
    for (const adminId of adminIds) {
      const res = await this.checkAndNotifyLowStock({ adminId, nowMs });
      alerted += res.alerted;
    }
    return { adminsChecked: adminIds.length, alerted };
  }

  private async validateAccountIds(adminId: string, accountIds: string[] | undefined): Promise<string[] | undefined> {
    if (!accountIds || accountIds.length === 0) return undefined;
    const unique = [...new Set(accountIds.map((id) => id.trim()).filter(Boolean))];
    for (const id of unique) {
      if (!UUID_RE.test(id)) throw new ServiceError(422, 'VALIDATION_FAILED', `无效账号 ID: ${id}`);
      const acc = await this.store.getAccount(adminId, id);
      if (!acc) throw new ServiceError(404, 'NOT_FOUND', `账号不存在: ${id}`);
    }
    return unique;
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

function normalizeCadence(raw: string): DigestCadence {
  const val = raw.trim().toLowerCase();
  if (!(DIGEST_CADENCES as readonly string[]).includes(val)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'cadence 仅支持 daily / weekly');
  }
  return val as DigestCadence;
}

function validateIntRange(raw: number, min: number, max: number, field: string): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 必须在 ${min} 到 ${max} 之间`);
  }
  return n;
}

function validateTimezone(raw: string): string {
  const tz = raw.trim() || 'Asia/Shanghai';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    throw new ServiceError(422, 'VALIDATION_FAILED', `无效时区: ${tz}`);
  }
}
