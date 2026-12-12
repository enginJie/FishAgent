import { createId } from './security.js';
import type {
  CouponStockAlertRuleRecord,
  DigestCadence,
  DigestRunRecord,
  DigestScheduleRecord,
  OpsBusinessSummary,
} from './ops-digest-domain.js';

export interface CreateDigestScheduleRow {
  adminId: string;
  name: string;
  enabled: boolean;
  cadence: DigestCadence;
  sendHour: number;
  sendMinute: number;
  weekday?: number;
  timezone: string;
  accountIds?: string[];
  staleDaysThreshold: number;
  lowStockThreshold: number;
  nextRunAt?: string;
}

export interface UpdateDigestScheduleRow {
  name?: string;
  enabled?: boolean;
  cadence?: DigestCadence;
  sendHour?: number;
  sendMinute?: number;
  weekday?: number | null;
  timezone?: string;
  accountIds?: string[] | null;
  staleDaysThreshold?: number;
  lowStockThreshold?: number;
  lastSentAt?: string;
  nextRunAt?: string | null;
}

export interface CreateDigestRunRow {
  adminId: string;
  scheduleId?: string;
  windowStart: string;
  windowEnd: string;
  summary: OpsBusinessSummary;
  markdownBody: string;
  deliveryCount: number;
}

export interface UpsertCouponStockAlertRuleRow {
  batchId: string;
  adminId: string;
  accountId: string;
  enabled: boolean;
  lowStockThreshold: number;
  lowDaysThreshold: number;
  cooldownHours: number;
}

export interface OpsDigestRepository {
  listSchedules(adminId: string): Promise<DigestScheduleRecord[]>;
  getSchedule(adminId: string, id: string): Promise<DigestScheduleRecord | undefined>;
  listDueSchedules(limit: number, now?: string): Promise<DigestScheduleRecord[]>;
  createSchedule(input: CreateDigestScheduleRow): Promise<DigestScheduleRecord>;
  updateSchedule(adminId: string, id: string, patch: UpdateDigestScheduleRow): Promise<DigestScheduleRecord | undefined>;
  deleteSchedule(adminId: string, id: string): Promise<boolean>;

  createDigestRun(input: CreateDigestRunRow): Promise<DigestRunRecord>;
  listDigestRuns(adminId: string, limit?: number): Promise<DigestRunRecord[]>;

  getCouponStockAlertRule(adminId: string, batchId: string): Promise<CouponStockAlertRuleRecord | undefined>;
  listCouponStockAlertRules(adminId: string): Promise<CouponStockAlertRuleRecord[]>;
  listAllEnabledStockAlertRules(limit?: number): Promise<CouponStockAlertRuleRecord[]>;
  upsertCouponStockAlertRule(input: UpsertCouponStockAlertRuleRow): Promise<CouponStockAlertRuleRecord>;
  markStockAlertSent(batchId: string, sentAt?: string): Promise<void>;
}

export class MemoryOpsDigestRepository implements OpsDigestRepository {
  private readonly schedules = new Map<string, DigestScheduleRecord>();
  private readonly runs: DigestRunRecord[] = [];
  private readonly stockRules = new Map<string, CouponStockAlertRuleRecord>();

  async listSchedules(adminId: string): Promise<DigestScheduleRecord[]> {
    return [...this.schedules.values()]
      .filter((s) => s.adminId === adminId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((s) => structuredClone(s));
  }

  async getSchedule(adminId: string, id: string): Promise<DigestScheduleRecord | undefined> {
    const found = this.schedules.get(id);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listDueSchedules(limit: number, now = new Date().toISOString()): Promise<DigestScheduleRecord[]> {
    const nowMs = Date.parse(now);
    return [...this.schedules.values()]
      .filter((s) => s.enabled && s.nextRunAt && Date.parse(s.nextRunAt) <= nowMs)
      .sort((a, b) => (a.nextRunAt ?? '').localeCompare(b.nextRunAt ?? ''))
      .slice(0, limit)
      .map((s) => structuredClone(s));
  }

  async createSchedule(input: CreateDigestScheduleRow): Promise<DigestScheduleRecord> {
    const now = new Date().toISOString();
    const record: DigestScheduleRecord = {
      id: createId(),
      adminId: input.adminId,
      name: input.name,
      enabled: input.enabled,
      cadence: input.cadence,
      sendHour: input.sendHour,
      sendMinute: input.sendMinute,
      weekday: input.weekday,
      timezone: input.timezone,
      accountIds: input.accountIds ? [...input.accountIds] : undefined,
      staleDaysThreshold: input.staleDaysThreshold,
      lowStockThreshold: input.lowStockThreshold,
      nextRunAt: input.nextRunAt,
      createdAt: now,
      updatedAt: now,
    };
    this.schedules.set(record.id, record);
    return structuredClone(record);
  }

  async updateSchedule(adminId: string, id: string, patch: UpdateDigestScheduleRow): Promise<DigestScheduleRecord | undefined> {
    const existing = this.schedules.get(id);
    if (!existing || existing.adminId !== adminId) return undefined;
    const updated: DigestScheduleRecord = {
      ...existing,
      name: patch.name ?? existing.name,
      enabled: patch.enabled ?? existing.enabled,
      cadence: patch.cadence ?? existing.cadence,
      sendHour: patch.sendHour ?? existing.sendHour,
      sendMinute: patch.sendMinute ?? existing.sendMinute,
      weekday: patch.weekday === null ? undefined : (patch.weekday ?? existing.weekday),
      timezone: patch.timezone ?? existing.timezone,
      accountIds: patch.accountIds === null ? undefined : (patch.accountIds ? [...patch.accountIds] : existing.accountIds),
      staleDaysThreshold: patch.staleDaysThreshold ?? existing.staleDaysThreshold,
      lowStockThreshold: patch.lowStockThreshold ?? existing.lowStockThreshold,
      lastSentAt: patch.lastSentAt ?? existing.lastSentAt,
      nextRunAt: patch.nextRunAt === null ? undefined : (patch.nextRunAt ?? existing.nextRunAt),
      updatedAt: new Date().toISOString(),
    };
    this.schedules.set(id, updated);
    return structuredClone(updated);
  }

  async deleteSchedule(adminId: string, id: string): Promise<boolean> {
    const existing = this.schedules.get(id);
    if (!existing || existing.adminId !== adminId) return false;
    return this.schedules.delete(id);
  }

  async createDigestRun(input: CreateDigestRunRow): Promise<DigestRunRecord> {
    const record: DigestRunRecord = {
      id: createId(),
      adminId: input.adminId,
      scheduleId: input.scheduleId,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      summary: structuredClone(input.summary),
      markdownBody: input.markdownBody,
      deliveryCount: input.deliveryCount,
      createdAt: new Date().toISOString(),
    };
    this.runs.unshift(record);
    return structuredClone(record);
  }

  async listDigestRuns(adminId: string, limit = 20): Promise<DigestRunRecord[]> {
    return this.runs
      .filter((r) => r.adminId === adminId)
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((r) => structuredClone(r));
  }

  async getCouponStockAlertRule(adminId: string, batchId: string): Promise<CouponStockAlertRuleRecord | undefined> {
    const found = this.stockRules.get(batchId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listCouponStockAlertRules(adminId: string): Promise<CouponStockAlertRuleRecord[]> {
    return [...this.stockRules.values()]
      .filter((r) => r.adminId === adminId)
      .map((r) => structuredClone(r));
  }

  async listAllEnabledStockAlertRules(limit = 200): Promise<CouponStockAlertRuleRecord[]> {
    return [...this.stockRules.values()]
      .filter((r) => r.enabled)
      .slice(0, limit)
      .map((r) => structuredClone(r));
  }

  async upsertCouponStockAlertRule(input: UpsertCouponStockAlertRuleRow): Promise<CouponStockAlertRuleRecord> {
    const existing = this.stockRules.get(input.batchId);
    const next: CouponStockAlertRuleRecord = {
      batchId: input.batchId,
      adminId: input.adminId,
      accountId: input.accountId,
      enabled: input.enabled,
      lowStockThreshold: input.lowStockThreshold,
      lowDaysThreshold: input.lowDaysThreshold,
      cooldownHours: input.cooldownHours,
      lastAlertedAt: existing?.lastAlertedAt,
      updatedAt: new Date().toISOString(),
    };
    this.stockRules.set(input.batchId, next);
    return structuredClone(next);
  }

  async markStockAlertSent(batchId: string, sentAt = new Date().toISOString()): Promise<void> {
    const existing = this.stockRules.get(batchId);
    if (existing) {
      existing.lastAlertedAt = sentAt;
      existing.updatedAt = sentAt;
    }
  }
}
