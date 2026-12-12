import type { Store } from './domain.js';
import type { NotificationService } from './notification-service.js';
import type { OpsRiskAndPricingService } from './ops-service.js';
import {
  LISTING_EXECUTION_MODES,
  computeStepDownTargetPrice,
  isWithinBeijingWindow,
  parseHHMM,
  type ListingActionJobRecord,
  type ListingActionJobStatus,
  type ListingActionKind,
  type ListingDiagnosticItem,
  type ListingExecutionMode,
  type ListingGrowthPolicyRecord,
} from './ops-growth-domain.js';
import type { OpsGrowthRepository } from './ops-growth-repository.js';
import type { XianyuListingOpsPort } from './xianyu-listing-ops.js';
import { createId, digestJson } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COOLDOWN_ON_RISK_MS = 6 * 3_600_000;

export class ListingGrowthService {
  private readonly accountChains = new Map<string, Promise<unknown>>();
  private readonly lastActionAtByAccount = new Map<string, number>();

  constructor(
    private readonly repository: OpsGrowthRepository,
    private readonly opsRiskPricing: OpsRiskAndPricingService,
    private readonly store: Store,
    private readonly listingOps: XianyuListingOpsPort,
    private readonly notifications?: NotificationService,
  ) {}

  async getPolicy(adminId: string, accountId: string): Promise<ListingGrowthPolicyRecord> {
    if (!UUID_RE.test(accountId)) throw new ServiceError(404, 'NOT_FOUND', '账号不存在');
    const account = await this.store.getAccount(adminId, accountId);
    if (!account) throw new ServiceError(404, 'NOT_FOUND', '账号不存在');
    const existing = await this.repository.getPolicy(adminId, accountId);
    return existing ?? {
      accountId,
      adminId,
      allowPolish: false,
      allowPriceStepDown: false,
      executionMode: 'approval_required',
      polishWindowStart: '09:30',
      polishWindowEnd: '21:30',
      maxPolishPerDay: 15,
      maxRepricePerDay: 5,
      minActionGapSeconds: 30,
      staleDaysThreshold: 7,
      stepDownPct: 3,
      stepDownCooldownHours: 72,
      updatedAt: account.updatedAt,
    };
  }

  async upsertPolicy(input: {
    adminId: string;
    accountId: string;
    allowPolish?: boolean;
    allowPriceStepDown?: boolean;
    executionMode?: string;
    polishWindowStart?: string;
    polishWindowEnd?: string;
    maxPolishPerDay?: number;
    maxRepricePerDay?: number;
    minActionGapSeconds?: number;
    staleDaysThreshold?: number;
    stepDownPct?: number;
    stepDownCooldownHours?: number;
    clearCooldown?: boolean;
    requestId: string;
    traceId: string;
  }): Promise<ListingGrowthPolicyRecord> {
    const current = await this.getPolicy(input.adminId, input.accountId);
    const executionMode = input.executionMode !== undefined
      ? normalizeExecutionMode(input.executionMode)
      : current.executionMode;
    const polishWindowStart = input.polishWindowStart !== undefined ? validateHHMM(input.polishWindowStart, 'polishWindowStart') : current.polishWindowStart;
    const polishWindowEnd = input.polishWindowEnd !== undefined ? validateHHMM(input.polishWindowEnd, 'polishWindowEnd') : current.polishWindowEnd;
    const maxPolishPerDay = validateInt(input.maxPolishPerDay ?? current.maxPolishPerDay, 0, 100, 'maxPolishPerDay');
    const maxRepricePerDay = validateInt(input.maxRepricePerDay ?? current.maxRepricePerDay, 0, 50, 'maxRepricePerDay');
    const minActionGapSeconds = validateInt(input.minActionGapSeconds ?? current.minActionGapSeconds, 15, 600, 'minActionGapSeconds');
    const staleDaysThreshold = validateInt(input.staleDaysThreshold ?? current.staleDaysThreshold, 1, 180, 'staleDaysThreshold');
    const stepDownPct = validateInt(input.stepDownPct ?? current.stepDownPct, 1, 30, 'stepDownPct');
    const stepDownCooldownHours = validateInt(input.stepDownCooldownHours ?? current.stepDownCooldownHours, 12, 720, 'stepDownCooldownHours');

    const saved = await this.repository.upsertPolicy({
      accountId: input.accountId,
      adminId: input.adminId,
      allowPolish: input.allowPolish ?? current.allowPolish,
      allowPriceStepDown: input.allowPriceStepDown ?? current.allowPriceStepDown,
      executionMode,
      polishWindowStart,
      polishWindowEnd,
      maxPolishPerDay,
      maxRepricePerDay,
      minActionGapSeconds,
      staleDaysThreshold,
      stepDownPct,
      stepDownCooldownHours,
      cooldownUntil: input.clearCooldown ? undefined : current.cooldownUntil,
    });
    await this.recordAudit(input.adminId, 'ops.listing_growth_policy.updated', input.accountId, input.requestId, input.traceId, {
      allowPolish: saved.allowPolish,
      allowPriceStepDown: saved.allowPriceStepDown,
      executionMode: saved.executionMode,
    });
    return saved;
  }

  async scanDiagnostics(input: {
    adminId: string;
    accountId?: string;
    accountIds?: string[];
    enqueueSuggestions?: boolean;
    nowMs?: number;
  }): Promise<{ items: ListingDiagnosticItem[]; jobsCreated: number }> {
    const nowMs = input.nowMs ?? Date.now();
    const allAccounts = (await this.store.listAccounts(input.adminId)).items;
    const allowedSet = input.accountIds ? new Set(input.accountIds) : undefined;
    const accounts = input.accountId
      ? allAccounts.filter((a) => a.id === input.accountId && (!allowedSet || allowedSet.has(a.id)))
      : allowedSet
        ? allAccounts.filter((a) => allowedSet.has(a.id))
        : allAccounts;

    const diagnostics: ListingDiagnosticItem[] = [];
    let jobsCreated = 0;

    for (const account of accounts) {
      const policy = await this.getPolicy(input.adminId, account.id);
      const products = (await this.store.listProducts(input.adminId, { accountId: account.id, status: 'published', page: 1, pageSize: 200 })).items;

      for (const product of products) {
        const pricing = await this.opsRiskPricing.resolveEffectivePricingForProduct(input.adminId, product);
        const createdMs = Date.parse(product.createdAt);
        const ageDays = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 86_400_000)) : 0;

        // Capture metrics snapshot from product attributes if available
        const attrs = (product.attributes ?? {}) as Record<string, unknown>;
        const browseCount = typeof attrs.browseCount === 'number' ? attrs.browseCount : undefined;
        const wantCount = typeof attrs.wantCount === 'number' ? attrs.wantCount : undefined;
        if (product.priceMinor !== undefined) {
          await this.repository.recordMetricsSnapshot({
            adminId: input.adminId,
            accountId: account.id,
            productId: product.id,
            priceMinor: product.priceMinor,
            browseCount,
            wantCount,
            status: product.status,
            capturedAt: new Date(nowMs).toISOString(),
          });
        }

        const snapshots = await this.repository.listMetricsSnapshots(product.id, 10);
        const oldestRecent = snapshots[snapshots.length - 1];
        const wantDelta7d = wantCount !== undefined && oldestRecent?.wantCount !== undefined
          ? Math.max(0, wantCount - oldestRecent.wantCount)
          : undefined;

        const isStale = ageDays >= policy.staleDaysThreshold && (wantDelta7d === undefined || wantDelta7d === 0);
        const median7d = pricing.marketMedian7dMinor;
        const overMarketPct = median7d && product.priceMinor
          ? Number((((product.priceMinor - median7d) / median7d) * 100).toFixed(1))
          : undefined;
        const isOverpriced = overMarketPct !== undefined && overMarketPct >= 10;

        let suggestedTargetPriceMinor: number | undefined;
        let blockedByHardFloor = false;
        if ((isStale || isOverpriced) && product.priceMinor !== undefined) {
          const step = computeStepDownTargetPrice({
            currentPriceMinor: product.priceMinor,
            stepDownPct: policy.stepDownPct,
            hardFloorMinor: pricing.effectiveHardFloorMinor,
          });
          suggestedTargetPriceMinor = step.targetPriceMinor;
          blockedByHardFloor = step.blockedByHardFloor;
        }

        const reasons: string[] = [];
        if (isStale) reasons.push(`在售 ${ageDays} 天（≥ ${policy.staleDaysThreshold} 天阈值）`);
        if (isOverpriced && overMarketPct !== undefined) {
          reasons.push(`当前价高于同类7天中位价 +${overMarketPct}%`);
        }
        if (blockedByHardFloor) {
          reasons.push('已触及绝对底价红线，停止建议降价');
        } else if (suggestedTargetPriceMinor !== undefined) {
          reasons.push(`建议阶梯下调至 ¥${(suggestedTargetPriceMinor / 100).toFixed(2)}`);
        }

        const itemUrl = product.externalProductRef
          ? `https://www.goofish.com/item?id=${encodeURIComponent(product.externalProductRef)}`
          : undefined;

        diagnostics.push({
          productId: product.id,
          accountId: account.id,
          externalProductRef: product.externalProductRef,
          title: product.title,
          goodsKind: pricing.goodsKind,
          currentPriceMinor: product.priceMinor,
          hardFloorMinor: pricing.effectiveHardFloorMinor,
          marketMedian7dMinor: median7d,
          overMarketPct,
          ageDays,
          wantDelta7d,
          isStale,
          isOverpriced,
          suggestedTargetPriceMinor,
          blockedByHardFloor,
          diagnosisSummary: reasons.length > 0 ? reasons.join('；') : '在售表现正常',
          itemUrl,
        });

        if (input.enqueueSuggestions && (isStale || isOverpriced) && suggestedTargetPriceMinor !== undefined && !blockedByHardFloor) {
          const cooldownSince = new Date(nowMs - policy.stepDownCooldownHours * 3_600_000).toISOString();
          const alreadyPendingOrRecent = await this.repository.hasRecentProductAction(product.id, 'price_step_down', cooldownSince);
          if (!alreadyPendingOrRecent) {
            await this.repository.createActionJob({
              adminId: input.adminId,
              accountId: account.id,
              productId: product.id,
              actionKind: 'price_step_down',
              status: 'suggested',
              beforePriceMinor: product.priceMinor,
              targetPriceMinor: suggestedTargetPriceMinor,
              hardFloorMinor: pricing.effectiveHardFloorMinor,
              marketMedianMinor: median7d,
              reason: reasons.join('；'),
            });
            jobsCreated += 1;
          }
        }
      }
    }

    if (jobsCreated > 0 && this.notifications) {
      const bucket = new Date(nowMs).toISOString().slice(0, 13);
      await this.notifications.publishEvent({
        adminId: input.adminId,
        accountId: input.accountId,
        eventType: 'ops.listing_growth',
        severity: 'info',
        dedupeKey: `listing_growth_diag:${input.accountId ?? 'all'}:${bucket}`,
        title: `【滞销/调价建议】新生成 ${jobsCreated} 条阶梯调价建议待审批`,
        bodyMarkdown: `系统已结合上架天数、绝对底价红线与 7d 行情中位价生成 ${jobsCreated} 条安全调价建议（均严格不低于商品底价），请前往「经营中心 → 流量运营」或通过 Hermes 审批。`,
        payload: { jobsCreated, accountId: input.accountId ?? null },
      }).catch(() => undefined);
    }

    diagnostics.sort((a, b) => Number(b.isStale || b.isOverpriced) - Number(a.isStale || a.isOverpriced) || b.ageDays - a.ageDays);
    return { items: diagnostics, jobsCreated };
  }

  async listJobs(adminId: string, filter?: { accountId?: string; status?: ListingActionJobStatus; actionKind?: ListingActionKind; limit?: number }): Promise<ListingActionJobRecord[]> {
    return this.repository.listActionJobs(adminId, filter);
  }

  async getJob(adminId: string, jobId: string): Promise<ListingActionJobRecord | undefined> {
    if (!UUID_RE.test(jobId)) return undefined;
    return this.repository.getActionJob(adminId, jobId);
  }

  async approveJob(input: { adminId: string; jobId: string; requestId: string; traceId: string; nowMs?: number; skipGap?: boolean }): Promise<ListingActionJobRecord> {
    if (!UUID_RE.test(input.jobId)) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');
    const job = await this.repository.getActionJob(input.adminId, input.jobId);
    if (!job) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');
    if (job.status !== 'suggested' && job.status !== 'approved') {
      throw new ServiceError(409, 'CONFLICT', `任务当前状态为 ${job.status}，无法重复审批执行`);
    }
    const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
    await this.repository.updateActionJob(input.adminId, job.id, { status: 'approved', approvedAt: nowIso });
    return this.executeJob(input.adminId, job.id, input.requestId, input.traceId, input.nowMs, undefined, input.skipGap);
  }

  async rejectJob(adminId: string, jobId: string, requestId: string, traceId: string): Promise<ListingActionJobRecord> {
    if (!UUID_RE.test(jobId)) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');
    const job = await this.repository.getActionJob(adminId, jobId);
    if (!job) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');
    if (job.status !== 'suggested' && job.status !== 'approved') {
      throw new ServiceError(409, 'CONFLICT', `任务当前状态为 ${job.status}，无法拒绝`);
    }
    const updated = await this.repository.updateActionJob(adminId, jobId, { status: 'rejected' });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');
    await this.recordAudit(adminId, 'ops.listing_action.rejected', jobId, requestId, traceId, { productId: job.productId });
    return updated;
  }

  async polishProductNow(input: {
    adminId: string;
    productId: string;
    dryRun?: boolean;
    requestId: string;
    traceId: string;
    nowMs?: number;
    skipGap?: boolean;
  }): Promise<ListingActionJobRecord> {
    if (!UUID_RE.test(input.productId)) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const product = await this.store.getProduct(input.adminId, input.productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', '商品不存在');
    const policy = await this.getPolicy(input.adminId, product.accountId);
    if (!input.dryRun && policy.executionMode !== 'dry_run' && !policy.allowPolish) {
      throw new ServiceError(409, 'LISTING_POLISH_DISABLED', '该账号尚未开启低频擦亮权限，请先在「经营中心 → 流量运营」中开启');
    }

    const nowMs = input.nowMs ?? Date.now();
    const todayStartIso = new Date(nowMs - 24 * 3_600_000).toISOString();
    if (await this.repository.hasRecentProductAction(product.id, 'polish', todayStartIso)) {
      throw new ServiceError(429, 'LISTING_POLISH_DAILY_LIMIT', '该商品 24 小时内已擦亮过，遵循低频防风控规则禁止重复擦亮');
    }

    const job = await this.repository.createActionJob({
      adminId: input.adminId,
      accountId: product.accountId,
      productId: product.id,
      actionKind: 'polish',
      status: 'approved',
      beforePriceMinor: product.priceMinor,
      reason: '低频商品擦亮',
      approvedAt: new Date(nowMs).toISOString(),
    });
    return this.executeJob(input.adminId, job.id, input.requestId, input.traceId, nowMs, input.dryRun, input.skipGap);
  }

  private async executeJob(
    adminId: string,
    jobId: string,
    requestId: string,
    traceId: string,
    nowMs = Date.now(),
    forceDryRun?: boolean,
    skipGap = false,
  ): Promise<ListingActionJobRecord> {
    const job = await this.repository.getActionJob(adminId, jobId);
    if (!job) throw new ServiceError(404, 'NOT_FOUND', '运营任务不存在');

    return this.withAccountSerial(job.accountId, async () => {
      const policy = await this.getPolicy(adminId, job.accountId);
      const effectiveDryRun = forceDryRun === true || policy.executionMode === 'dry_run';

      // Enforce account risk cooldown
      if (policy.cooldownUntil && Date.parse(policy.cooldownUntil) > nowMs) {
        const skipped = await this.repository.updateActionJob(adminId, job.id, {
          status: 'skipped',
          errorCode: 'LISTING_GROWTH_COOLDOWN',
          errorMessage: `账号处于风控冷却期至 ${policy.cooldownUntil}`,
        });
        return skipped ?? job;
      }

      // Enforce daily cap per action kind
      const dayStartIso = new Date(nowMs - 24 * 3_600_000).toISOString();
      const cap = job.actionKind === 'polish' ? policy.maxPolishPerDay : policy.maxRepricePerDay;
      const used = await this.repository.countExecutedToday(job.accountId, job.actionKind, dayStartIso);
      if (used >= cap) {
        const skipped = await this.repository.updateActionJob(adminId, job.id, {
          status: 'skipped',
          errorCode: 'LISTING_DAILY_QUOTA_EXCEEDED',
          errorMessage: `已达单账号每日${job.actionKind === 'polish' ? '擦亮' : '调价'}上限（${cap} 次）`,
        });
        return skipped ?? job;
      }

      const product = await this.store.getProduct(adminId, job.productId);
      if (!product) {
        const failed = await this.repository.updateActionJob(adminId, job.id, {
          status: 'failed',
          errorCode: 'PRODUCT_NOT_FOUND',
          errorMessage: '关联商品不存在',
        });
        return failed ?? job;
      }

      // Re-verify hard floor right before executing price step-down!
      if (job.actionKind === 'price_step_down') {
        const pricing = await this.opsRiskPricing.resolveEffectivePricingForProduct(adminId, product);
        const floor = pricing.effectiveHardFloorMinor;
        if (job.targetPriceMinor === undefined || (floor !== undefined && job.targetPriceMinor < floor)) {
          const skipped = await this.repository.updateActionJob(adminId, job.id, {
            status: 'skipped',
            errorCode: 'PRICE_FLOOR_GUARD_BLOCKED',
            errorMessage: '目标价格低于当前有效绝对底价红线，已取消调价',
          });
          return skipped ?? job;
        }
        if (!effectiveDryRun && !policy.allowPriceStepDown) {
          throw new ServiceError(409, 'LISTING_REPRICE_DISABLED', '该账号尚未开启阶梯调价执行权限，可在政策中开启或使用演练模式');
        }
      }

      if (effectiveDryRun) {
        const dry = await this.repository.updateActionJob(adminId, job.id, {
          status: 'dry_run',
          executedAt: new Date(nowMs).toISOString(),
        });
        await this.recordAudit(adminId, `ops.listing_${job.actionKind}.dry_run`, job.id, requestId, traceId, {
          productId: job.productId,
          targetPriceMinor: job.targetPriceMinor ?? null,
        });
        return dry ?? job;
      }

      // Enforce per-account min action gap pacing
      const lastMs = this.lastActionAtByAccount.get(job.accountId) ?? 0;
      const elapsed = Date.now() - lastMs;
      const minGapMs = policy.minActionGapSeconds * 1000;
      if (!skipGap && lastMs > 0 && elapsed < minGapMs && process.env.NODE_ENV !== 'test') {
        await new Promise((resolve) => setTimeout(resolve, minGapMs - elapsed));
      }

      await this.repository.updateActionJob(adminId, job.id, { status: 'executing' });
      const extItemId = product.externalProductRef ?? '';
      const outcome = job.actionKind === 'polish'
        ? await this.listingOps.polishItem({ adminId, accountId: job.accountId, externalItemId: extItemId })
        : await this.listingOps.updateItemPrice({ adminId, accountId: job.accountId, externalItemId: extItemId, targetPriceMinor: job.targetPriceMinor! });

      this.lastActionAtByAccount.set(job.accountId, Date.now());

      if (outcome.success) {
        if (job.actionKind === 'price_step_down' && job.targetPriceMinor !== undefined) {
          await this.store.updateProduct({
            adminId,
            productId: product.id,
            expectedConfigVersion: product.configVersion,
            patch: { priceMinor: job.targetPriceMinor },
          }).catch(() => undefined);
        }
        const done = await this.repository.updateActionJob(adminId, job.id, {
          status: 'executed',
          executedAt: new Date(nowMs).toISOString(),
        });
        await this.recordAudit(adminId, `ops.listing_${job.actionKind}.executed`, job.id, requestId, traceId, {
          productId: job.productId,
          targetPriceMinor: job.targetPriceMinor ?? null,
        });
        return done ?? job;
      }

      if (outcome.riskTriggered) {
        const cooldownUntil = new Date(nowMs + COOLDOWN_ON_RISK_MS).toISOString();
        await this.repository.setAccountCooldown(job.accountId, cooldownUntil);
        if (this.notifications) {
          await this.notifications.publishEvent({
            adminId,
            accountId: job.accountId,
            eventType: 'ops.listing_growth',
            severity: 'critical',
            dedupeKey: `listing_growth_risk:${job.accountId}:${new Date(nowMs).toISOString().slice(0, 13)}`,
            title: '【流量运营熔断】擦亮/调价触发闲鱼风控，已暂停 6 小时',
            bodyMarkdown: `商品 ${product.title} 执行 ${job.actionKind} 时返回风控信号（${outcome.errorCode}），系统已自动熔断该账号流量运营 6 小时以保护主号安全。`,
            payload: { accountId: job.accountId, jobId: job.id, cooldownUntil },
          }).catch(() => undefined);
        }
      }

      const failed = await this.repository.updateActionJob(adminId, job.id, {
        status: 'failed',
        errorCode: outcome.errorCode ?? 'EXECUTION_FAILED',
        errorMessage: outcome.message ?? '执行失败',
      });
      return failed ?? job;
    });
  }

  async runAutoSweepOnce(nowMs = Date.now()): Promise<{ accountsChecked: number; actionsExecuted: number }> {
    const policies = await this.repository.listAllPolicies();
    let actionsExecuted = 0;
    for (const policy of policies) {
      if (policy.executionMode !== 'auto') continue;
      if (policy.cooldownUntil && Date.parse(policy.cooldownUntil) > nowMs) continue;
      if (!isWithinBeijingWindow(policy.polishWindowStart, policy.polishWindowEnd, nowMs)) continue;

      if (policy.allowPolish) {
        const dayStart = new Date(nowMs - 24 * 3_600_000).toISOString();
        const used = await this.repository.countExecutedToday(policy.accountId, 'polish', dayStart);
        if (used < policy.maxPolishPerDay) {
          const products = (await this.store.listProducts(policy.adminId, { accountId: policy.accountId, status: 'published', page: 1, pageSize: 50 })).items;
          for (const prod of products) {
            if (!prod.externalProductRef) continue;
            if (await this.repository.hasRecentProductAction(prod.id, 'polish', dayStart)) continue;
            // Execute at most 1 polish per account per sweep tick to spread traffic organically
            const res = await this.polishProductNow({
              adminId: policy.adminId,
              productId: prod.id,
              requestId: `growth_worker_${createId()}`,
              traceId: `growth_worker_${createId()}`,
              nowMs,
            });
            if (res.status === 'executed' || res.status === 'dry_run') actionsExecuted += 1;
            break;
          }
        }
      }
    }
    return { accountsChecked: policies.length, actionsExecuted };
  }

  private async withAccountSerial<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.accountChains.get(accountId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const next = prev.then(() => gate);
    this.accountChains.set(accountId, next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.accountChains.get(accountId) === next) {
        this.accountChains.delete(accountId);
      }
    }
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

function normalizeExecutionMode(raw: string): ListingExecutionMode {
  const val = raw.trim().toLowerCase();
  if (!(LISTING_EXECUTION_MODES as readonly string[]).includes(val)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'executionMode 仅支持 dry_run / approval_required / auto');
  }
  return val as ListingExecutionMode;
}

function validateHHMM(raw: string, field: string): string {
  const trimmed = raw.trim();
  if (parseHHMM(trimmed) === undefined) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 格式须为 HH:mm（例如 09:30）`);
  }
  return trimmed;
}

function validateInt(raw: number, min: number, max: number, field: string): number {
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} 必须在 ${min} 到 ${max} 之间`);
  }
  return n;
}
