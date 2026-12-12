import type { Pool } from 'pg';
import type {
  CouponStockAlertRuleRecord,
  DigestCadence,
  DigestRunRecord,
  DigestScheduleRecord,
  OpsBusinessSummary,
} from './ops-digest-domain.js';
import type {
  CreateDigestRunRow,
  CreateDigestScheduleRow,
  OpsDigestRepository,
  UpdateDigestScheduleRow,
  UpsertCouponStockAlertRuleRow,
} from './ops-digest-repository.js';

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function optionalIso(v: unknown): string | undefined {
  return v ? iso(v) : undefined;
}

function mapSchedule(row: Record<string, unknown>): DigestScheduleRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    name: String(row.name),
    enabled: Boolean(row.enabled),
    cadence: String(row.cadence) as DigestCadence,
    sendHour: Number(row.send_hour),
    sendMinute: Number(row.send_minute),
    weekday: row.weekday === null || row.weekday === undefined ? undefined : Number(row.weekday),
    timezone: String(row.timezone),
    accountIds: Array.isArray(row.account_ids) ? row.account_ids.map(String) : undefined,
    staleDaysThreshold: Number(row.stale_days_threshold ?? 14),
    lowStockThreshold: Number(row.low_stock_threshold ?? 5),
    lastSentAt: optionalIso(row.last_sent_at),
    nextRunAt: optionalIso(row.next_run_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapRun(row: Record<string, unknown>): DigestRunRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    scheduleId: typeof row.schedule_id === 'string' ? row.schedule_id : undefined,
    windowStart: iso(row.window_start),
    windowEnd: iso(row.window_end),
    summary: (row.summary_json ?? {}) as OpsBusinessSummary,
    markdownBody: String(row.markdown_body),
    deliveryCount: Number(row.delivery_count ?? 0),
    createdAt: iso(row.created_at),
  };
}

function mapStockRule(row: Record<string, unknown>): CouponStockAlertRuleRecord {
  return {
    batchId: String(row.batch_id),
    adminId: String(row.admin_id),
    accountId: String(row.account_id),
    enabled: Boolean(row.enabled),
    lowStockThreshold: Number(row.low_stock_threshold ?? 5),
    lowDaysThreshold: Number(row.low_days_threshold ?? 3),
    cooldownHours: Number(row.cooldown_hours ?? 12),
    lastAlertedAt: optionalIso(row.last_alerted_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresOpsDigestRepository implements OpsDigestRepository {
  constructor(private readonly pool: Pool) {}

  async listSchedules(adminId: string): Promise<DigestScheduleRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.digest_schedules WHERE admin_id = $1::uuid ORDER BY created_at DESC`,
      [adminId],
    );
    return res.rows.map(mapSchedule);
  }

  async getSchedule(adminId: string, id: string): Promise<DigestScheduleRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.digest_schedules WHERE admin_id = $1::uuid AND id = $2::uuid LIMIT 1`,
      [adminId, id],
    );
    return res.rows[0] ? mapSchedule(res.rows[0]) : undefined;
  }

  async listDueSchedules(limit: number, now = new Date().toISOString()): Promise<DigestScheduleRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.digest_schedules
       WHERE enabled = true AND next_run_at IS NOT NULL AND next_run_at <= $1::timestamptz
       ORDER BY next_run_at ASC
       LIMIT $2`,
      [now, limit],
    );
    return res.rows.map(mapSchedule);
  }

  async createSchedule(input: CreateDigestScheduleRow): Promise<DigestScheduleRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.digest_schedules (
         admin_id, name, enabled, cadence, send_hour, send_minute, weekday,
         timezone, account_ids, stale_days_threshold, low_stock_threshold, next_run_at
       )
       VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10, $11, $12::timestamptz)
       RETURNING *`,
      [
        input.adminId,
        input.name,
        input.enabled,
        input.cadence,
        input.sendHour,
        input.sendMinute,
        input.weekday ?? null,
        input.timezone,
        input.accountIds ?? null,
        input.staleDaysThreshold,
        input.lowStockThreshold,
        input.nextRunAt ?? null,
      ],
    );
    return mapSchedule(res.rows[0]);
  }

  async updateSchedule(adminId: string, id: string, patch: UpdateDigestScheduleRow): Promise<DigestScheduleRecord | undefined> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [adminId, id];
    const add = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.enabled !== undefined) add('enabled', patch.enabled);
    if (patch.cadence !== undefined) add('cadence', patch.cadence);
    if (patch.sendHour !== undefined) add('send_hour', patch.sendHour);
    if (patch.sendMinute !== undefined) add('send_minute', patch.sendMinute);
    if (patch.weekday !== undefined) add('weekday', patch.weekday);
    if (patch.timezone !== undefined) add('timezone', patch.timezone);
    if (patch.accountIds !== undefined) add('account_ids', patch.accountIds, '::uuid[]');
    if (patch.staleDaysThreshold !== undefined) add('stale_days_threshold', patch.staleDaysThreshold);
    if (patch.lowStockThreshold !== undefined) add('low_stock_threshold', patch.lowStockThreshold);
    if (patch.lastSentAt !== undefined) add('last_sent_at', patch.lastSentAt, '::timestamptz');
    if (patch.nextRunAt !== undefined) add('next_run_at', patch.nextRunAt, '::timestamptz');

    const res = await this.pool.query(
      `UPDATE ops.digest_schedules SET ${sets.join(', ')}
       WHERE admin_id = $1::uuid AND id = $2::uuid
       RETURNING *`,
      params,
    );
    return res.rows[0] ? mapSchedule(res.rows[0]) : undefined;
  }

  async deleteSchedule(adminId: string, id: string): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM ops.digest_schedules WHERE admin_id = $1::uuid AND id = $2::uuid`,
      [adminId, id],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async createDigestRun(input: CreateDigestRunRow): Promise<DigestRunRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.digest_runs (admin_id, schedule_id, window_start, window_end, summary_json, markdown_body, delivery_count)
       VALUES ($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, $5::jsonb, $6, $7)
       RETURNING *`,
      [
        input.adminId,
        input.scheduleId ?? null,
        input.windowStart,
        input.windowEnd,
        JSON.stringify(input.summary),
        input.markdownBody,
        input.deliveryCount,
      ],
    );
    return mapRun(res.rows[0]);
  }

  async listDigestRuns(adminId: string, limit = 20): Promise<DigestRunRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.digest_runs WHERE admin_id = $1::uuid ORDER BY created_at DESC LIMIT $2`,
      [adminId, Math.max(1, Math.min(100, limit))],
    );
    return res.rows.map(mapRun);
  }

  async getCouponStockAlertRule(adminId: string, batchId: string): Promise<CouponStockAlertRuleRecord | undefined> {
    const res = await this.pool.query(
      `SELECT * FROM ops.coupon_stock_alert_rules WHERE admin_id = $1::uuid AND batch_id = $2::uuid LIMIT 1`,
      [adminId, batchId],
    );
    return res.rows[0] ? mapStockRule(res.rows[0]) : undefined;
  }

  async listCouponStockAlertRules(adminId: string): Promise<CouponStockAlertRuleRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.coupon_stock_alert_rules WHERE admin_id = $1::uuid`,
      [adminId],
    );
    return res.rows.map(mapStockRule);
  }

  async listAllEnabledStockAlertRules(limit = 200): Promise<CouponStockAlertRuleRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM ops.coupon_stock_alert_rules WHERE enabled = true ORDER BY updated_at ASC LIMIT $1`,
      [limit],
    );
    return res.rows.map(mapStockRule);
  }

  async upsertCouponStockAlertRule(input: UpsertCouponStockAlertRuleRow): Promise<CouponStockAlertRuleRecord> {
    const res = await this.pool.query(
      `INSERT INTO ops.coupon_stock_alert_rules (batch_id, admin_id, account_id, enabled, low_stock_threshold, low_days_threshold, cooldown_hours)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)
       ON CONFLICT (batch_id)
       DO UPDATE SET
         account_id = EXCLUDED.account_id,
         enabled = EXCLUDED.enabled,
         low_stock_threshold = EXCLUDED.low_stock_threshold,
         low_days_threshold = EXCLUDED.low_days_threshold,
         cooldown_hours = EXCLUDED.cooldown_hours,
         updated_at = now()
       RETURNING *`,
      [
        input.batchId,
        input.adminId,
        input.accountId,
        input.enabled,
        input.lowStockThreshold,
        input.lowDaysThreshold,
        input.cooldownHours,
      ],
    );
    return mapStockRule(res.rows[0]);
  }

  async markStockAlertSent(batchId: string, sentAt = new Date().toISOString()): Promise<void> {
    await this.pool.query(
      `UPDATE ops.coupon_stock_alert_rules SET last_alerted_at = $2::timestamptz, updated_at = now() WHERE batch_id = $1::uuid`,
      [batchId, sentAt],
    );
  }
}
