import type { Pool } from 'pg';
import type {
  ListingActionJobRecord,
  ListingActionJobStatus,
  ListingActionKind,
  ListingExecutionMode,
  ListingGrowthPolicyRecord,
  ListingMetricsSnapshotRecord,
} from './ops-growth-domain.js';
import type { CreateListingActionJobRow, OpsGrowthRepository } from './ops-growth-repository.js';

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function optionalIso(v: unknown): string | undefined {
  return v ? iso(v) : undefined;
}

function optionalNum(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
}

function mapPolicy(row: Record<string, unknown>): ListingGrowthPolicyRecord {
  return {
    accountId: String(row.account_id),
    adminId: String(row.admin_id),
    allowPolish: Boolean(row.allow_polish),
    allowPriceStepDown: Boolean(row.allow_price_step_down),
    executionMode: String(row.execution_mode) as ListingExecutionMode,
    polishWindowStart: String(row.polish_window_start),
    polishWindowEnd: String(row.polish_window_end),
    maxPolishPerDay: Number(row.max_polish_per_day),
    maxRepricePerDay: Number(row.max_reprice_per_day),
    minActionGapSeconds: Number(row.min_action_gap_seconds),
    staleDaysThreshold: Number(row.stale_days_threshold),
    stepDownPct: Number(row.step_down_pct),
    stepDownCooldownHours: Number(row.step_down_cooldown_hours),
    cooldownUntil: optionalIso(row.cooldown_until),
    updatedAt: iso(row.updated_at),
  };
}

function mapSnapshot(row: Record<string, unknown>): ListingMetricsSnapshotRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    productId: String(row.product_id),
    priceMinor: Number(row.price_minor),
    browseCount: optionalNum(row.browse_count),
    wantCount: optionalNum(row.want_count),
    status: String(row.status),
    capturedAt: iso(row.captured_at),
  };
}

function mapJob(row: Record<string, unknown>): ListingActionJobRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    productId: String(row.product_id),
    actionKind: String(row.action_kind) as ListingActionKind,
    status: String(row.status) as ListingActionJobStatus,
    beforePriceMinor: optionalNum(row.before_price_minor),
    targetPriceMinor: optionalNum(row.target_price_minor),
    hardFloorMinor: optionalNum(row.hard_floor_minor),
    marketMedianMinor: optionalNum(row.market_median_minor),
    reason: String(row.reason),
    errorCode: typeof row.error_code === 'string' ? row.error_code : undefined,
    errorMessage: typeof row.error_message === 'string' ? row.error_message : undefined,
    approvedAt: optionalIso(row.approved_at),
    executedAt: optionalIso(row.executed_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresOpsGrowthRepository implements OpsGrowthRepository {
  constructor(private readonly pool: Pool) {}

  async getPolicy(adminId: string, accountId: string): Promise<ListingGrowthPolicyRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.listing_growth_policies WHERE admin_id = $1::uuid AND account_id = $2::uuid LIMIT 1`,
      [adminId, accountId],
    );
    return res.rows[0] ? mapPolicy(res.rows[0]) : undefined;
  }

  async listAllPolicies(): Promise<ListingGrowthPolicyRecord[]> {
    const res = await this.pool.query(`SELECT * FROM ops.listing_growth_policies ORDER BY updated_at DESC`);
    return res.rows.map(mapPolicy);
  }

  async upsertPolicy(input: Omit<ListingGrowthPolicyRecord, 'updatedAt'>): Promise<ListingGrowthPolicyRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.listing_growth_policies (
         account_id, admin_id, allow_polish, allow_price_step_down, execution_mode,
         polish_window_start, polish_window_end, max_polish_per_day, max_reprice_per_day,
         min_action_gap_seconds, stale_days_threshold, step_down_pct, step_down_cooldown_hours, cooldown_until
       )
       VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::timestamptz)
       ON CONFLICT (account_id)
       DO UPDATE SET
         allow_polish = EXCLUDED.allow_polish,
         allow_price_step_down = EXCLUDED.allow_price_step_down,
         execution_mode = EXCLUDED.execution_mode,
         polish_window_start = EXCLUDED.polish_window_start,
         polish_window_end = EXCLUDED.polish_window_end,
         max_polish_per_day = EXCLUDED.max_polish_per_day,
         max_reprice_per_day = EXCLUDED.max_reprice_per_day,
         min_action_gap_seconds = EXCLUDED.min_action_gap_seconds,
         stale_days_threshold = EXCLUDED.stale_days_threshold,
         step_down_pct = EXCLUDED.step_down_pct,
         step_down_cooldown_hours = EXCLUDED.step_down_cooldown_hours,
         cooldown_until = EXCLUDED.cooldown_until,
         updated_at = now()
       RETURNING *`,
      [
        input.accountId,
        input.adminId,
        input.allowPolish,
        input.allowPriceStepDown,
        input.executionMode,
        input.polishWindowStart,
        input.polishWindowEnd,
        input.maxPolishPerDay,
        input.maxRepricePerDay,
        input.minActionGapSeconds,
        input.staleDaysThreshold,
        input.stepDownPct,
        input.stepDownCooldownHours,
        input.cooldownUntil ?? null,
      ],
    );
    return mapPolicy(res.rows[0]);
  }

  async setAccountCooldown(accountId: string, cooldownUntil: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE ops.listing_growth_policies SET cooldown_until = $2::timestamptz, updated_at = now() WHERE account_id = $1::uuid`,
      [accountId, cooldownUntil],
    );
  }

  async recordMetricsSnapshot(input: Omit<ListingMetricsSnapshotRecord, 'id'>): Promise<{ snapshot?: ListingMetricsSnapshotRecord; changed: boolean }> {
    const latestRes = await this.pool.query(
      `SELECT * FROM ops.listing_metrics_snapshots WHERE product_id = $1::uuid ORDER BY captured_at DESC LIMIT 1`,
      [input.productId],
    );
    const latest = latestRes.rows[0] ? mapSnapshot(latestRes.rows[0]) : undefined;
    if (
      latest
      && latest.priceMinor === input.priceMinor
      && latest.browseCount === input.browseCount
      && latest.wantCount === input.wantCount
      && latest.status === input.status
    ) {
      return { snapshot: latest, changed: false };
    }
    const res = await this.pool.query(
      `INSERT INTO ops.listing_metrics_snapshots (admin_id, account_id, product_id, price_minor, browse_count, want_count, status, captured_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::timestamptz)
       RETURNING *`,
      [input.adminId, input.accountId, input.productId, input.priceMinor, input.browseCount ?? null, input.wantCount ?? null, input.status, input.capturedAt],
    );
    return { snapshot: mapSnapshot(res.rows[0]), changed: true };
  }

  async listMetricsSnapshots(productId: string, limit = 30): Promise<ListingMetricsSnapshotRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.listing_metrics_snapshots WHERE product_id = $1::uuid ORDER BY captured_at DESC LIMIT $2`,
      [productId, Math.max(1, Math.min(200, limit))],
    );
    return res.rows.map(mapSnapshot);
  }

  async createActionJob(input: CreateListingActionJobRow): Promise<ListingActionJobRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.listing_action_jobs (
         admin_id, account_id, product_id, action_kind, status,
         before_price_minor, target_price_minor, hard_floor_minor, market_median_minor,
         reason, error_code, error_message, approved_at, executed_at
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz, $14::timestamptz)
       RETURNING *`,
      [
        input.adminId,
        input.accountId,
        input.productId,
        input.actionKind,
        input.status,
        input.beforePriceMinor ?? null,
        input.targetPriceMinor ?? null,
        input.hardFloorMinor ?? null,
        input.marketMedianMinor ?? null,
        input.reason,
        input.errorCode ?? null,
        input.errorMessage ?? null,
        input.approvedAt ?? null,
        input.executedAt ?? null,
      ],
    );
    return mapJob(res.rows[0]);
  }

  async getActionJob(adminId: string, jobId: string): Promise<ListingActionJobRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.listing_action_jobs WHERE admin_id = $1::uuid AND id = $2::uuid LIMIT 1`,
      [adminId, jobId],
    );
    return res.rows[0] ? mapJob(res.rows[0]) : undefined;
  }

  async listActionJobs(adminId: string, filter: { accountId?: string; status?: ListingActionJobStatus; actionKind?: ListingActionKind; limit?: number } = {}): Promise<ListingActionJobRecord[]> {
    const clauses = ['admin_id = $1::uuid'];
    const params: unknown[] = [adminId];
    if (filter.accountId) {
      params.push(filter.accountId);
      clauses.push(`account_id = $${params.length}::uuid`);
    }
    if (filter.status) {
      params.push(filter.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filter.actionKind) {
      params.push(filter.actionKind);
      clauses.push(`action_kind = $${params.length}`);
    }
    params.push(Math.max(1, Math.min(200, filter.limit ?? 100)));
    const res = await this.pool.query(
      `SELECT * FROM ops.listing_action_jobs WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return res.rows.map(mapJob);
  }

  async updateActionJob(adminId: string, jobId: string, patch: Partial<Pick<ListingActionJobRecord, 'status' | 'errorCode' | 'errorMessage' | 'approvedAt' | 'executedAt'>>): Promise<ListingActionJobRecord | undefined> {
    const sets = ['updated_at = now()'];
    const params: unknown[] = [adminId, jobId];
    const add = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.status !== undefined) add('status', patch.status);
    if (patch.errorCode !== undefined) add('error_code', patch.errorCode);
    if (patch.errorMessage !== undefined) add('error_message', patch.errorMessage);
    if (patch.approvedAt !== undefined) add('approved_at', patch.approvedAt, '::timestamptz');
    if (patch.executedAt !== undefined) add('executed_at', patch.executedAt, '::timestamptz');

    const res = await this.pool.query(
      `UPDATE ops.listing_action_jobs SET ${sets.join(', ')} WHERE admin_id = $1::uuid AND id = $2::uuid RETURNING *`,
      params,
    );
    return res.rows[0] ? mapJob(res.rows[0]) : undefined;
  }

  async countExecutedToday(accountId: string, actionKind: ListingActionKind, sinceIso: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT count(*)::int AS cnt FROM ops.listing_action_jobs
       WHERE account_id = $1::uuid AND action_kind = $2
         AND status IN ('executed', 'dry_run')
         AND COALESCE(executed_at, created_at) >= $3::timestamptz`,
      [accountId, actionKind, sinceIso],
    );
    return Number(res.rows[0]?.cnt ?? 0);
  }

  async hasRecentProductAction(productId: string, actionKind: ListingActionKind, sinceIso: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM ops.listing_action_jobs
       WHERE product_id = $1::uuid AND action_kind = $2
         AND status NOT IN ('rejected', 'failed', 'skipped')
         AND COALESCE(executed_at, created_at) >= $3::timestamptz
       LIMIT 1`,
      [productId, actionKind, sinceIso],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
