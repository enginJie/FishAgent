import type {
  NotificationChannelKind,
  NotificationChannelRecord,
  NotificationDeliveryRecord,
  NotificationDeliveryStatus,
  NotificationEventType,
  NotificationQuietHours,
  NotificationSeverity,
} from './notification-domain.js';
import { createId } from './security.js';

export interface CreateNotificationChannelRow {
  adminId: string;
  name: string;
  kind: NotificationChannelKind;
  enabled: boolean;
  config: Record<string, unknown>;
  secretCiphertext?: string;
  eventTypes: NotificationEventType[];
  accountIds?: string[];
  quietHours?: NotificationQuietHours;
}

export interface UpdateNotificationChannelRow {
  name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secretCiphertext?: string | null;
  eventTypes?: NotificationEventType[];
  accountIds?: string[] | null;
  quietHours?: NotificationQuietHours | null;
}

export interface EnqueueNotificationDeliveryRow {
  adminId: string;
  channelId: string;
  eventType: NotificationEventType;
  severity: NotificationSeverity;
  dedupeKey: string;
  title: string;
  bodyMarkdown: string;
  payload: Record<string, unknown>;
  status?: NotificationDeliveryStatus;
  nextAttemptAt?: string;
}

export interface NotificationDeliveryQuery {
  channelId?: string;
  eventType?: NotificationEventType;
  status?: NotificationDeliveryStatus;
  limit?: number;
}

export interface ClaimedDelivery {
  delivery: NotificationDeliveryRecord;
  channel: NotificationChannelRecord;
}

export interface NotificationRepository {
  createChannel(input: CreateNotificationChannelRow): Promise<NotificationChannelRecord>;
  listChannels(adminId: string): Promise<NotificationChannelRecord[]>;
  getChannel(adminId: string, channelId: string): Promise<NotificationChannelRecord | undefined>;
  getChannelById(channelId: string): Promise<NotificationChannelRecord | undefined>;
  listMatchingChannels(adminId: string, eventType: NotificationEventType, accountId?: string): Promise<NotificationChannelRecord[]>;
  updateChannel(adminId: string, channelId: string, patch: UpdateNotificationChannelRow): Promise<NotificationChannelRecord | undefined>;
  deleteChannel(adminId: string, channelId: string): Promise<boolean>;
  enqueueDelivery(input: EnqueueNotificationDeliveryRow): Promise<{ delivery: NotificationDeliveryRecord; deduplicated: boolean }>;
  listDeliveries(adminId: string, query?: NotificationDeliveryQuery): Promise<NotificationDeliveryRecord[]>;
  claimDueDeliveries(limit: number, now?: string): Promise<ClaimedDelivery[]>;
  markDeliverySent(deliveryId: string, providerMessageId?: string): Promise<void>;
  markDeliveryRetry(deliveryId: string, nextAttemptAt: string, errorMessage: string): Promise<void>;
  markDeliveryFailed(deliveryId: string, errorMessage: string): Promise<void>;
  markDeliverySuppressed(deliveryId: string, reason: string): Promise<void>;
  pollInbox(adminId: string, input?: { channelId?: string; limit?: number }): Promise<NotificationDeliveryRecord[]>;
  ackInbox(adminId: string, deliveryIds: string[]): Promise<number>;
  cleanupDeliveries(createdBefore: string, limit?: number): Promise<number>;
  removeAccountReference(accountId: string): Promise<void>;
}

export class MemoryNotificationRepository implements NotificationRepository {
  private readonly channels = new Map<string, NotificationChannelRecord>();
  private readonly deliveries = new Map<string, NotificationDeliveryRecord>();
  private readonly dedupeIndex = new Map<string, string>();

  async createChannel(input: CreateNotificationChannelRow): Promise<NotificationChannelRecord> {
    const now = new Date().toISOString();
    const record: NotificationChannelRecord = {
      id: createId(),
      adminId: input.adminId,
      name: input.name,
      kind: input.kind,
      enabled: input.enabled,
      config: structuredClone(input.config),
      secretCiphertext: input.secretCiphertext,
      eventTypes: [...input.eventTypes],
      accountIds: input.accountIds ? [...input.accountIds] : undefined,
      quietHours: input.quietHours ? structuredClone(input.quietHours) : undefined,
      createdAt: now,
      updatedAt: now,
    };
    this.channels.set(record.id, record);
    return structuredClone(record);
  }

  async listChannels(adminId: string): Promise<NotificationChannelRecord[]> {
    return [...this.channels.values()]
      .filter((row) => row.adminId === adminId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((row) => structuredClone(row));
  }

  async getChannel(adminId: string, channelId: string): Promise<NotificationChannelRecord | undefined> {
    const row = this.channels.get(channelId);
    return row && row.adminId === adminId ? structuredClone(row) : undefined;
  }

  async getChannelById(channelId: string): Promise<NotificationChannelRecord | undefined> {
    const row = this.channels.get(channelId);
    return row ? structuredClone(row) : undefined;
  }

  async listMatchingChannels(adminId: string, eventType: NotificationEventType, accountId?: string): Promise<NotificationChannelRecord[]> {
    return [...this.channels.values()]
      .filter((row) => {
        if (row.adminId !== adminId || !row.enabled) return false;
        if (!row.eventTypes.includes(eventType)) return false;
        if (accountId && row.accountIds && row.accountIds.length > 0 && !row.accountIds.includes(accountId)) return false;
        return true;
      })
      .map((row) => structuredClone(row));
  }

  async updateChannel(adminId: string, channelId: string, patch: UpdateNotificationChannelRow): Promise<NotificationChannelRecord | undefined> {
    const current = this.channels.get(channelId);
    if (!current || current.adminId !== adminId) return undefined;
    const updated: NotificationChannelRecord = {
      ...current,
      name: patch.name !== undefined ? patch.name : current.name,
      enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
      config: patch.config !== undefined ? structuredClone(patch.config) : current.config,
      secretCiphertext: patch.secretCiphertext === null ? undefined : patch.secretCiphertext !== undefined ? patch.secretCiphertext : current.secretCiphertext,
      eventTypes: patch.eventTypes !== undefined ? [...patch.eventTypes] : current.eventTypes,
      accountIds: patch.accountIds === null ? undefined : patch.accountIds !== undefined ? [...patch.accountIds] : current.accountIds,
      quietHours: patch.quietHours === null ? undefined : patch.quietHours !== undefined ? structuredClone(patch.quietHours) : current.quietHours,
      updatedAt: new Date().toISOString(),
    };
    this.channels.set(channelId, updated);
    return structuredClone(updated);
  }

  async deleteChannel(adminId: string, channelId: string): Promise<boolean> {
    const current = this.channels.get(channelId);
    if (!current || current.adminId !== adminId) return false;
    this.channels.delete(channelId);
    for (const [id, delivery] of this.deliveries.entries()) {
      if (delivery.channelId === channelId) {
        this.deliveries.delete(id);
        this.dedupeIndex.delete(`${channelId}:${delivery.dedupeKey}`);
      }
    }
    return true;
  }

  async enqueueDelivery(input: EnqueueNotificationDeliveryRow): Promise<{ delivery: NotificationDeliveryRecord; deduplicated: boolean }> {
    const dedupeCompound = `${input.channelId}:${input.dedupeKey}`;
    const existingId = this.dedupeIndex.get(dedupeCompound);
    if (existingId) {
      const existing = this.deliveries.get(existingId);
      if (existing) return { delivery: this.enrich(existing), deduplicated: true };
    }
    const now = new Date().toISOString();
    const record: NotificationDeliveryRecord = {
      id: createId(),
      adminId: input.adminId,
      channelId: input.channelId,
      eventType: input.eventType,
      severity: input.severity,
      dedupeKey: input.dedupeKey,
      title: input.title,
      bodyMarkdown: input.bodyMarkdown,
      payload: structuredClone(input.payload),
      status: input.status ?? 'pending',
      attemptCount: 0,
      nextAttemptAt: input.nextAttemptAt ?? now,
      createdAt: now,
      updatedAt: now,
    };
    this.deliveries.set(record.id, record);
    this.dedupeIndex.set(dedupeCompound, record.id);
    return { delivery: this.enrich(record), deduplicated: false };
  }

  async listDeliveries(adminId: string, query: NotificationDeliveryQuery = {}): Promise<NotificationDeliveryRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    return [...this.deliveries.values()]
      .filter((row) => {
        if (row.adminId !== adminId) return false;
        if (query.channelId && row.channelId !== query.channelId) return false;
        if (query.eventType && row.eventType !== query.eventType) return false;
        if (query.status && row.status !== query.status) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit)
      .map((row) => this.enrich(row));
  }

  async claimDueDeliveries(limit: number, now = new Date().toISOString()): Promise<ClaimedDelivery[]> {
    const nowMs = Date.parse(now);
    const maxItems = Math.max(1, Math.min(100, Math.trunc(limit)));
    const claimed: ClaimedDelivery[] = [];
    const candidates = [...this.deliveries.values()]
      .filter((row) => {
        const channel = this.channels.get(row.channelId);
        if (!channel || channel.kind === 'hermes_inbox') return false;
        return row.status === 'pending' && Date.parse(row.nextAttemptAt) <= nowMs;
      })
      .sort((a, b) => Date.parse(a.nextAttemptAt) - Date.parse(b.nextAttemptAt))
      .slice(0, maxItems);

    for (const row of candidates) {
      const channel = this.channels.get(row.channelId);
      if (!channel) continue;
      const updated: NotificationDeliveryRecord = {
        ...row,
        status: 'processing',
        attemptCount: row.attemptCount + 1,
        updatedAt: now,
      };
      this.deliveries.set(row.id, updated);
      claimed.push({ delivery: this.enrich(updated), channel: structuredClone(channel) });
    }
    return claimed;
  }

  async markDeliverySent(deliveryId: string, providerMessageId?: string): Promise<void> {
    const row = this.deliveries.get(deliveryId);
    if (!row) return;
    this.deliveries.set(deliveryId, {
      ...row,
      status: 'sent',
      providerMessageId,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    });
  }

  async markDeliveryRetry(deliveryId: string, nextAttemptAt: string, errorMessage: string): Promise<void> {
    const row = this.deliveries.get(deliveryId);
    if (!row) return;
    this.deliveries.set(deliveryId, {
      ...row,
      status: 'pending',
      nextAttemptAt,
      lastError: errorMessage,
      updatedAt: new Date().toISOString(),
    });
  }

  async markDeliveryFailed(deliveryId: string, errorMessage: string): Promise<void> {
    const row = this.deliveries.get(deliveryId);
    if (!row) return;
    this.deliveries.set(deliveryId, {
      ...row,
      status: 'failed',
      lastError: errorMessage,
      updatedAt: new Date().toISOString(),
    });
  }

  async markDeliverySuppressed(deliveryId: string, reason: string): Promise<void> {
    const row = this.deliveries.get(deliveryId);
    if (!row) return;
    this.deliveries.set(deliveryId, {
      ...row,
      status: 'suppressed',
      lastError: reason,
      updatedAt: new Date().toISOString(),
    });
  }

  async pollInbox(adminId: string, input: { channelId?: string; limit?: number } = {}): Promise<NotificationDeliveryRecord[]> {
    const limit = Math.max(1, Math.min(100, Math.trunc(input.limit ?? 20)));
    return [...this.deliveries.values()]
      .filter((row) => {
        if (row.adminId !== adminId || row.status !== 'pending') return false;
        const channel = this.channels.get(row.channelId);
        if (!channel || channel.kind !== 'hermes_inbox') return false;
        if (input.channelId && row.channelId !== input.channelId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(0, limit)
      .map((row) => this.enrich(row));
  }

  async ackInbox(adminId: string, deliveryIds: string[]): Promise<number> {
    const now = new Date().toISOString();
    let count = 0;
    for (const id of new Set(deliveryIds)) {
      const row = this.deliveries.get(id);
      if (!row || row.adminId !== adminId || row.status !== 'pending') continue;
      const channel = this.channels.get(row.channelId);
      if (!channel || channel.kind !== 'hermes_inbox') continue;
      this.deliveries.set(id, { ...row, status: 'consumed', consumedAt: now, updatedAt: now });
      count += 1;
    }
    return count;
  }

  async cleanupDeliveries(createdBefore: string, limit = 1000): Promise<number> {
    const cutoffMs = Date.parse(createdBefore);
    if (!Number.isFinite(cutoffMs)) return 0;
    const victims = [...this.deliveries.values()]
      .filter((row) => Date.parse(row.createdAt) < cutoffMs)
      .slice(0, Math.max(1, Math.trunc(limit)));
    for (const row of victims) {
      this.deliveries.delete(row.id);
      this.dedupeIndex.delete(`${row.channelId}:${row.dedupeKey}`);
    }
    return victims.length;
  }

  async removeAccountReference(accountId: string): Promise<void> {
    for (const [id, row] of this.channels.entries()) {
      if (!row.accountIds || !row.accountIds.includes(accountId)) continue;
      this.channels.set(id, {
        ...row,
        accountIds: row.accountIds.filter((item) => item !== accountId),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  private enrich(row: NotificationDeliveryRecord): NotificationDeliveryRecord {
    const channel = this.channels.get(row.channelId);
    return structuredClone({
      ...row,
      channelKind: channel?.kind,
      channelName: channel?.name,
    });
  }
}
