import { createId } from './security.js';
import type {
  ListingActionJobRecord,
  ListingActionJobStatus,
  ListingActionKind,
  ListingGrowthPolicyRecord,
  ListingMetricsSnapshotRecord,
} from './ops-growth-domain.js';

export interface CreateListingActionJobRow {
  adminId: string;
  accountId: string;
  productId: string;
  actionKind: ListingActionKind;
  status: ListingActionJobStatus;
  beforePriceMinor?: number;
  targetPriceMinor?: number;
  hardFloorMinor?: number;
  marketMedianMinor?: number;
  reason: string;
  errorCode?: string;
  errorMessage?: string;
  approvedAt?: string;
  executedAt?: string;
}

export interface OpsGrowthRepository {
  getPolicy(adminId: string, accountId: string): Promise<ListingGrowthPolicyRecord | undefined>;
  listAllPolicies(): Promise<ListingGrowthPolicyRecord[]>;
  upsertPolicy(input: Omit<ListingGrowthPolicyRecord, 'updatedAt'>): Promise<ListingGrowthPolicyRecord>;
  setAccountCooldown(accountId: string, cooldownUntil: string | null): Promise<void>;

  recordMetricsSnapshot(input: Omit<ListingMetricsSnapshotRecord, 'id'>): Promise<{ snapshot?: ListingMetricsSnapshotRecord; changed: boolean }>;
  listMetricsSnapshots(productId: string, limit?: number): Promise<ListingMetricsSnapshotRecord[]>;

  createActionJob(input: CreateListingActionJobRow): Promise<ListingActionJobRecord>;
  getActionJob(adminId: string, jobId: string): Promise<ListingActionJobRecord | undefined>;
  listActionJobs(adminId: string, filter?: { accountId?: string; status?: ListingActionJobStatus; actionKind?: ListingActionKind; limit?: number }): Promise<ListingActionJobRecord[]>;
  updateActionJob(adminId: string, jobId: string, patch: Partial<Pick<ListingActionJobRecord, 'status' | 'errorCode' | 'errorMessage' | 'approvedAt' | 'executedAt'>>): Promise<ListingActionJobRecord | undefined>;
  countExecutedToday(accountId: string, actionKind: ListingActionKind, sinceIso: string): Promise<number>;
  hasRecentProductAction(productId: string, actionKind: ListingActionKind, sinceIso: string): Promise<boolean>;
}

export class MemoryOpsGrowthRepository implements OpsGrowthRepository {
  private readonly policies = new Map<string, ListingGrowthPolicyRecord>();
  private readonly snapshots = new Map<string, ListingMetricsSnapshotRecord[]>();
  private readonly jobs = new Map<string, ListingActionJobRecord>();

  async getPolicy(adminId: string, accountId: string): Promise<ListingGrowthPolicyRecord | undefined> {
    const found = this.policies.get(accountId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listAllPolicies(): Promise<ListingGrowthPolicyRecord[]> {
    return [...this.policies.values()].map((p) => structuredClone(p));
  }

  async upsertPolicy(input: Omit<ListingGrowthPolicyRecord, 'updatedAt'>): Promise<ListingGrowthPolicyRecord> {
    const next: ListingGrowthPolicyRecord = {
      ...input,
      updatedAt: new Date().toISOString(),
    };
    this.policies.set(input.accountId, next);
    return structuredClone(next);
  }

  async setAccountCooldown(accountId: string, cooldownUntil: string | null): Promise<void> {
    const found = this.policies.get(accountId);
    if (found) {
      found.cooldownUntil = cooldownUntil ?? undefined;
      found.updatedAt = new Date().toISOString();
    }
  }

  async recordMetricsSnapshot(input: Omit<ListingMetricsSnapshotRecord, 'id'>): Promise<{ snapshot?: ListingMetricsSnapshotRecord; changed: boolean }> {
    const list = this.snapshots.get(input.productId) ?? [];
    const latest = list[0];
    if (
      latest
      && latest.priceMinor === input.priceMinor
      && latest.browseCount === input.browseCount
      && latest.wantCount === input.wantCount
      && latest.status === input.status
    ) {
      return { snapshot: structuredClone(latest), changed: false };
    }
    const created: ListingMetricsSnapshotRecord = { id: createId(), ...input };
    list.unshift(created);
    this.snapshots.set(input.productId, list);
    return { snapshot: structuredClone(created), changed: true };
  }

  async listMetricsSnapshots(productId: string, limit = 30): Promise<ListingMetricsSnapshotRecord[]> {
    return (this.snapshots.get(productId) ?? []).slice(0, limit).map((s) => structuredClone(s));
  }

  async createActionJob(input: CreateListingActionJobRow): Promise<ListingActionJobRecord> {
    const now = new Date().toISOString();
    const record: ListingActionJobRecord = {
      id: createId(),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(record.id, record);
    return structuredClone(record);
  }

  async getActionJob(adminId: string, jobId: string): Promise<ListingActionJobRecord | undefined> {
    const found = this.jobs.get(jobId);
    if (!found || found.adminId !== adminId) return undefined;
    return structuredClone(found);
  }

  async listActionJobs(adminId: string, filter: { accountId?: string; status?: ListingActionJobStatus; actionKind?: ListingActionKind; limit?: number } = {}): Promise<ListingActionJobRecord[]> {
    const limit = Math.max(1, Math.min(200, filter.limit ?? 100));
    return [...this.jobs.values()]
      .filter((j) => j.adminId === adminId)
      .filter((j) => !filter.accountId || j.accountId === filter.accountId)
      .filter((j) => !filter.status || j.status === filter.status)
      .filter((j) => !filter.actionKind || j.actionKind === filter.actionKind)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((j) => structuredClone(j));
  }

  async updateActionJob(adminId: string, jobId: string, patch: Partial<Pick<ListingActionJobRecord, 'status' | 'errorCode' | 'errorMessage' | 'approvedAt' | 'executedAt'>>): Promise<ListingActionJobRecord | undefined> {
    const existing = this.jobs.get(jobId);
    if (!existing || existing.adminId !== adminId) return undefined;
    const updated: ListingActionJobRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.jobs.set(jobId, updated);
    return structuredClone(updated);
  }

  async countExecutedToday(accountId: string, actionKind: ListingActionKind, sinceIso: string): Promise<number> {
    const sinceMs = Date.parse(sinceIso);
    let count = 0;
    for (const j of this.jobs.values()) {
      if (j.accountId !== accountId || j.actionKind !== actionKind) continue;
      if (j.status !== 'executed' && j.status !== 'dry_run') continue;
      const ms = Date.parse(j.executedAt ?? j.createdAt);
      if (Number.isFinite(ms) && ms >= sinceMs) count += 1;
    }
    return count;
  }

  async hasRecentProductAction(productId: string, actionKind: ListingActionKind, sinceIso: string): Promise<boolean> {
    const sinceMs = Date.parse(sinceIso);
    for (const j of this.jobs.values()) {
      if (j.productId !== productId || j.actionKind !== actionKind) continue;
      if (j.status === 'rejected' || j.status === 'failed' || j.status === 'skipped') continue;
      const ms = Date.parse(j.executedAt ?? j.createdAt);
      if (Number.isFinite(ms) && ms >= sinceMs) return true;
    }
    return false;
  }
}
