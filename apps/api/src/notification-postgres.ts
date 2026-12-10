import type { Pool } from 'pg';
import type {
  NotificationChannelKind,
  NotificationChannelRecord,
  NotificationDeliveryRecord,
  NotificationDeliveryStatus,
  NotificationEventType,
  NotificationQuietHours,
  NotificationSeverity,
} from './notification-domain.js';
import type {
  ClaimedDelivery,
  CreateNotificationChannelRow,
  EnqueueNotificationDeliveryRow,
  NotificationDeliveryQuery,
  NotificationRepository,
  UpdateNotificationChannelRow,
} from './notification-repository.js';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function optionalIso(value: unknown): string | undefined {
  return value ? iso(value) : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function mapChannelRow(row: Record<string, unknown>): NotificationChannelRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    name: String(row.name),
    kind: String(row.kind) as NotificationChannelKind,
    enabled: Boolean(row.enabled),
    config: asRecord(row.config_json),
    secretCiphertext: typeof row.secret_ciphertext === 'string' ? row.secret_ciphertext : undefined,
    eventTypes: Array.isArray(row.event_types) ? row.event_types.map((item) => String(item) as NotificationEventType) : [],
    accountIds: Array.isArray(row.account_ids) ? row.account_ids.map((item) => String(item)) : undefined,
    quietHours: row.quiet_hours_json ? (asRecord(row.quiet_hours_json) as unknown as NotificationQuietHours) : undefined,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapDeliveryRow(row: Record<string, unknown>): NotificationDeliveryRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    channelId: String(row.channel_id),
    channelKind: typeof row.channel_kind === 'string' ? (row.channel_kind as NotificationChannelKind) : undefined,
    channelName: typeof row.channel_name === 'string' ? row.channel_name : undefined,
    eventType: String(row.event_type) as NotificationEventType,
    severity: String(row.severity) as NotificationSeverity,
    dedupeKey: String(row.dedupe_key),
    title: String(row.title),
    bodyMarkdown: String(row.body_markdown),
    payload: asRecord(row.payload_json),
    status: String(row.status) as NotificationDeliveryStatus,
    attemptCount: Number(row.attempt_count),
    nextAttemptAt: iso(row.next_attempt_at),
    lastError: typeof row.last_error === 'string' ? row.last_error : undefined,
    providerMessageId: typeof row.provider_message_id === 'string' ? row.provider_message_id : undefined,
    consumedAt: optionalIso(row.consumed_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresNotificationRepository implements NotificationRepository {
  constructor(private readonly pool: Pool) {}

  async createChannel(input: CreateNotificationChannelRow): Promise<NotificationChannelRecord> {
    const result = await this.pool.query(
      `insert into notifications.channels
        (admin_id, name, kind, enabled, config_json, secret_ciphertext, event_types, account_ids, quiet_hours_json)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7::text[], $8::uuid[], $9::jsonb)
       returning *`,
      [
        input.adminId,
        input.name,
        input.kind,
        input.enabled,
        JSON.stringify(input.config),
        input.secretCiphertext ?? null,
        input.eventTypes,
        input.accountIds ?? null,
        input.quietHours ? JSON.stringify(input.quietHours) : null,
      ],
    );
    return mapChannelRow(result.rows[0]);
  }

  async listChannels(adminId: string): Promise<NotificationChannelRecord[]> {
    const result = await this.pool.query(
      `select * from notifications.channels where admin_id = $1 order by created_at desc`,
      [adminId],
    );
    return result.rows.map(mapChannelRow);
  }

  async getChannel(adminId: string, channelId: string): Promise<NotificationChannelRecord | undefined> {
    const result = await this.pool.query(
      `select * from notifications.channels where id = $1 and admin_id = $2`,
      [channelId, adminId],
    );
    return result.rows[0] ? mapChannelRow(result.rows[0]) : undefined;
  }

  async getChannelById(channelId: string): Promise<NotificationChannelRecord | undefined> {
    const result = await this.pool.query(
      `select * from notifications.channels where id = $1`,
      [channelId],
    );
    return result.rows[0] ? mapChannelRow(result.rows[0]) : undefined;
  }

  async listMatchingChannels(adminId: string, eventType: NotificationEventType, accountId?: string): Promise<NotificationChannelRecord[]> {
    const result = await this.pool.query(
      `select * from notifications.channels
        where admin_id = $1
          and enabled = true
          and $2 = any(event_types)
          and ($3::uuid is null or account_ids is null or cardinality(account_ids) = 0 or $3::uuid = any(account_ids))
        order by created_at asc`,
      [adminId, eventType, accountId ?? null],
    );
    return result.rows.map(mapChannelRow);
  }

  async updateChannel(adminId: string, channelId: string, patch: UpdateNotificationChannelRow): Promise<NotificationChannelRecord | undefined> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [channelId, adminId];
    if (patch.name !== undefined) {
      params.push(patch.name);
      sets.push(`name = $${params.length}`);
    }
    if (patch.enabled !== undefined) {
      params.push(patch.enabled);
      sets.push(`enabled = $${params.length}`);
    }
    if (patch.config !== undefined) {
      params.push(JSON.stringify(patch.config));
      sets.push(`config_json = $${params.length}::jsonb`);
    }
    if (patch.secretCiphertext !== undefined) {
      params.push(patch.secretCiphertext);
      sets.push(`secret_ciphertext = $${params.length}`);
    }
    if (patch.eventTypes !== undefined) {
      params.push(patch.eventTypes);
      sets.push(`event_types = $${params.length}::text[]`);
    }
    if (patch.accountIds !== undefined) {
      params.push(patch.accountIds);
      sets.push(`account_ids = $${params.length}::uuid[]`);
    }
    if (patch.quietHours !== undefined) {
      params.push(patch.quietHours ? JSON.stringify(patch.quietHours) : null);
      sets.push(`quiet_hours_json = $${params.length}::jsonb`);
    }
    const result = await this.pool.query(
      `update notifications.channels set ${sets.join(', ')} where id = $1 and admin_id = $2 returning *`,
      params,
    );
    return result.rows[0] ? mapChannelRow(result.rows[0]) : undefined;
  }

  async deleteChannel(adminId: string, channelId: string): Promise<boolean> {
    const result = await this.pool.query(
      `delete from notifications.channels where id = $1 and admin_id = $2`,
      [channelId, adminId],
    );
    return (result.rowCount ?? 0) === 1;
  }

  async enqueueDelivery(input: EnqueueNotificationDeliveryRow): Promise<{ delivery: NotificationDeliveryRecord; deduplicated: boolean }> {
    const inserted = await this.pool.query(
      `insert into notifications.deliveries
        (admin_id, channel_id, event_type, severity, dedupe_key, title, body_markdown, payload_json, status, next_attempt_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, coalesce($10::timestamptz, now()))
       on conflict (channel_id, dedupe_key) do nothing
       returning *`,
      [
        input.adminId,
        input.channelId,
        input.eventType,
        input.severity,
        input.dedupeKey,
        input.title,
        input.bodyMarkdown,
        JSON.stringify(input.payload),
        input.status ?? 'pending',
        input.nextAttemptAt ?? null,
      ],
    );
    if (inserted.rows[0]) {
      const enriched = await this.pool.query(
        `select d.*, c.kind as channel_kind, c.name as channel_name
           from notifications.deliveries d
           join notifications.channels c on c.id = d.channel_id
          where d.id = $1`,
        [inserted.rows[0].id],
      );
      return { delivery: mapDeliveryRow(enriched.rows[0] ?? inserted.rows[0]), deduplicated: false };
    }
    const existing = await this.pool.query(
      `select d.*, c.kind as channel_kind, c.name as channel_name
         from notifications.deliveries d
         join notifications.channels c on c.id = d.channel_id
        where d.channel_id = $1 and d.dedupe_key = $2`,
      [input.channelId, input.dedupeKey],
    );
    return { delivery: mapDeliveryRow(existing.rows[0]), deduplicated: true };
  }

  async listDeliveries(adminId: string, query: NotificationDeliveryQuery = {}): Promise<NotificationDeliveryRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const conditions = ['d.admin_id = $1'];
    const params: unknown[] = [adminId];
    if (query.channelId) {
      params.push(query.channelId);
      conditions.push(`d.channel_id = $${params.length}`);
    }
    if (query.eventType) {
      params.push(query.eventType);
      conditions.push(`d.event_type = $${params.length}`);
    }
    if (query.status) {
      params.push(query.status);
      conditions.push(`d.status = $${params.length}`);
    }
    params.push(limit);
    const result = await this.pool.query(
      `select d.*, c.kind as channel_kind, c.name as channel_name
         from notifications.deliveries d
         join notifications.channels c on c.id = d.channel_id
        where ${conditions.join(' and ')}
        order by d.created_at desc
        limit $${params.length}`,
      params,
    );
    return result.rows.map(mapDeliveryRow);
  }

  async claimDueDeliveries(limit: number, now = new Date().toISOString()): Promise<ClaimedDelivery[]> {
    const maxItems = Math.max(1, Math.min(100, Math.trunc(limit)));
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const selected = await client.query(
        `select d.id
           from notifications.deliveries d
           join notifications.channels c on c.id = d.channel_id
          where d.status = 'pending'
            and d.next_attempt_at <= $1::timestamptz
            and c.kind <> 'hermes_inbox'
          order by d.next_attempt_at asc, d.created_at asc
          for update of d skip locked
          limit $2`,
        [now, maxItems],
      );
      if (selected.rows.length === 0) {
        await client.query('commit');
        return [];
      }
      const ids = selected.rows.map((row) => String(row.id));
      const updated = await client.query(
        `update notifications.deliveries d
            set status = 'processing',
                attempt_count = d.attempt_count + 1,
                updated_at = now()
          where d.id = any($1::uuid[])
          returning d.*`,
        [ids],
      );
      const channelIds = [...new Set(updated.rows.map((row) => String(row.channel_id)))];
      const channelsResult = await client.query(
        `select * from notifications.channels where id = any($1::uuid[])`,
        [channelIds],
      );
      await client.query('commit');
      const channelMap = new Map(channelsResult.rows.map((row) => [String(row.id), mapChannelRow(row)]));
      const claimed: ClaimedDelivery[] = [];
      for (const row of updated.rows) {
        const channel = channelMap.get(String(row.channel_id));
        if (!channel) continue;
        claimed.push({
          delivery: mapDeliveryRow({ ...row, channel_kind: channel.kind, channel_name: channel.name }),
          channel,
        });
      }
      return claimed;
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async markDeliverySent(deliveryId: string, providerMessageId?: string): Promise<void> {
    await this.pool.query(
      `update notifications.deliveries
          set status = 'sent',
              provider_message_id = $2,
              last_error = null,
              updated_at = now()
        where id = $1`,
      [deliveryId, providerMessageId ?? null],
    );
  }

  async markDeliveryRetry(deliveryId: string, nextAttemptAt: string, errorMessage: string): Promise<void> {
    await this.pool.query(
      `update notifications.deliveries
          set status = 'pending',
              next_attempt_at = $2::timestamptz,
              last_error = $3,
              updated_at = now()
        where id = $1`,
      [deliveryId, nextAttemptAt, errorMessage.slice(0, 500)],
    );
  }

  async markDeliveryFailed(deliveryId: string, errorMessage: string): Promise<void> {
    await this.pool.query(
      `update notifications.deliveries
          set status = 'failed',
              last_error = $2,
              updated_at = now()
        where id = $1`,
      [deliveryId, errorMessage.slice(0, 500)],
    );
  }

  async markDeliverySuppressed(deliveryId: string, reason: string): Promise<void> {
    await this.pool.query(
      `update notifications.deliveries
          set status = 'suppressed',
              last_error = $2,
              updated_at = now()
        where id = $1`,
      [deliveryId, reason.slice(0, 500)],
    );
  }

  async pollInbox(adminId: string, input: { channelId?: string; limit?: number } = {}): Promise<NotificationDeliveryRecord[]> {
    const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 20)));
    const result = await this.pool.query(
      `select d.*, c.kind as channel_kind, c.name as channel_name
         from notifications.deliveries d
         join notifications.channels c on c.id = d.channel_id
        where d.admin_id = $1
          and d.status = 'pending'
          and c.kind = 'hermes_inbox'
          and ($2::uuid is null or d.channel_id = $2::uuid)
        order by d.created_at asc
        limit $3`,
      [adminId, input.channelId ?? null, limit],
    );
    return result.rows.map(mapDeliveryRow);
  }

  async ackInbox(adminId: string, deliveryIds: string[]): Promise<number> {
    if (deliveryIds.length === 0) return 0;
    const result = await this.pool.query(
      `update notifications.deliveries d
          set status = 'consumed',
              consumed_at = now(),
              updated_at = now()
         from notifications.channels c
        where d.channel_id = c.id
          and c.kind = 'hermes_inbox'
          and d.admin_id = $1
          and d.status = 'pending'
          and d.id = any($2::uuid[])`,
      [adminId, [...new Set(deliveryIds)]],
    );
    return result.rowCount ?? 0;
  }

  async cleanupDeliveries(createdBefore: string, limit = 1000): Promise<number> {
    const result = await this.pool.query(
      `with victims as (
         select id from notifications.deliveries
          where created_at < $1::timestamptz
          order by created_at, id
          for update skip locked
          limit $2
       )
       delete from notifications.deliveries d using victims where d.id = victims.id`,
      [createdBefore, Math.max(1, Math.min(10_000, Math.trunc(limit)))],
    );
    return result.rowCount ?? 0;
  }

  async removeAccountReference(accountId: string): Promise<void> {
    await this.pool.query(
      `update notifications.channels
          set account_ids = array_remove(account_ids, $1::uuid),
              updated_at = now()
        where account_ids is not null and $1::uuid = any(account_ids)`,
      [accountId],
    );
  }
}
