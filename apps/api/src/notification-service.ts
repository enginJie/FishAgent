import type { Store } from './domain.js';
import { decryptCredentialValue, encryptCredentialValue } from './credential-crypto.js';
import {
  NOTIFICATION_CHANNEL_KIND_SET,
  NOTIFICATION_EVENT_TYPE_SET,
  NOTIFICATION_SEVERITIES,
  toNotificationChannelPublicView,
  type NotificationChannelKind,
  type NotificationChannelPublicView,
  type NotificationChannelRecord,
  type NotificationDeliveryRecord,
  type NotificationEventType,
  type NotificationQuietHours,
  type NotificationSeverity,
  type PublishNotificationEventInput,
} from './notification-domain.js';
import type { NotificationDeliveryQuery, NotificationRepository } from './notification-repository.js';
import { NotificationAdapters, type NotificationSendResult } from './notification-adapters.js';
import { createId, digestJson } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const SEVERITY_SET = new Set<string>(NOTIFICATION_SEVERITIES);

export interface CreateNotificationChannelInput {
  adminId: string;
  name: string;
  kind: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secret?: string;
  eventTypes: string[];
  accountIds?: string[];
  quietHours?: NotificationQuietHours | null;
  requestId: string;
  traceId: string;
}

export interface UpdateNotificationChannelInput {
  adminId: string;
  channelId: string;
  name?: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  secret?: string | null;
  eventTypes?: string[];
  accountIds?: string[] | null;
  quietHours?: NotificationQuietHours | null;
  requestId: string;
  traceId: string;
}

export class NotificationService {
  constructor(
    private readonly repository: NotificationRepository,
    private readonly store: Store,
    private readonly adapters: NotificationAdapters,
    private readonly encryptionKey: string,
  ) {}

  async listChannels(adminId: string): Promise<NotificationChannelPublicView[]> {
    const items = await this.repository.listChannels(adminId);
    return items.map(toNotificationChannelPublicView);
  }

  async getChannel(adminId: string, channelId: string): Promise<NotificationChannelPublicView | undefined> {
    if (!UUID_RE.test(channelId)) return undefined;
    const item = await this.repository.getChannel(adminId, channelId);
    return item ? toNotificationChannelPublicView(item) : undefined;
  }

  async createChannel(input: CreateNotificationChannelInput): Promise<NotificationChannelPublicView> {
    const name = normalizeChannelName(input.name);
    const kind = normalizeChannelKind(input.kind);
    const eventTypes = normalizeEventTypes(input.eventTypes);
    const config = normalizeChannelConfig(kind, input.config ?? {});
    const accountIds = await this.validateAccountIds(input.adminId, input.accountIds);
    const quietHours = input.quietHours ? normalizeQuietHours(input.quietHours) : undefined;
    const rawSecret = typeof input.secret === 'string' && input.secret.trim() ? input.secret.trim() : undefined;
    if (kind === 'wecom_app' && !rawSecret) {
      throw new ServiceError(422, 'VALIDATION_FAILED', '微工作台渠道必须提供企业微信应用 corpSecret');
    }
    const secretCiphertext = rawSecret ? encryptCredentialValue(rawSecret, this.encryptionKey) : undefined;

    const created = await this.repository.createChannel({
      adminId: input.adminId,
      name,
      kind,
      enabled: input.enabled ?? true,
      config,
      secretCiphertext,
      eventTypes,
      accountIds,
      quietHours,
    });

    await this.recordAudit(input.adminId, 'notifications.channel.created', created.id, input.requestId, input.traceId, {
      kind: created.kind,
      enabled: created.enabled,
      eventTypes: created.eventTypes,
      hasSecret: Boolean(created.secretCiphertext),
    });

    return toNotificationChannelPublicView(created);
  }

  async updateChannel(input: UpdateNotificationChannelInput): Promise<NotificationChannelPublicView> {
    if (!UUID_RE.test(input.channelId)) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');
    const existing = await this.repository.getChannel(input.adminId, input.channelId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');

    const name = input.name !== undefined ? normalizeChannelName(input.name) : undefined;
    const config = input.config !== undefined ? normalizeChannelConfig(existing.kind, { ...existing.config, ...input.config }) : undefined;
    const eventTypes = input.eventTypes !== undefined ? normalizeEventTypes(input.eventTypes) : undefined;
    const accountIds = input.accountIds === null
      ? null
      : input.accountIds !== undefined
        ? await this.validateAccountIds(input.adminId, input.accountIds)
        : undefined;
    const quietHours = input.quietHours === null
      ? null
      : input.quietHours !== undefined
        ? normalizeQuietHours(input.quietHours)
        : undefined;

    let secretCiphertext: string | null | undefined;
    if (input.secret === null) {
      if (existing.kind === 'wecom_app') throw new ServiceError(422, 'VALIDATION_FAILED', '微工作台渠道不能清空 corpSecret');
      secretCiphertext = null;
    } else if (typeof input.secret === 'string' && input.secret.trim()) {
      secretCiphertext = encryptCredentialValue(input.secret.trim(), this.encryptionKey);
    }

    const updated = await this.repository.updateChannel(input.adminId, input.channelId, {
      name,
      enabled: input.enabled,
      config,
      secretCiphertext,
      eventTypes,
      accountIds,
      quietHours,
    });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');

    await this.recordAudit(input.adminId, 'notifications.channel.updated', updated.id, input.requestId, input.traceId, {
      kind: updated.kind,
      enabled: updated.enabled,
      eventTypes: updated.eventTypes,
      secretUpdated: secretCiphertext !== undefined,
    });

    return toNotificationChannelPublicView(updated);
  }

  async deleteChannel(input: { adminId: string; channelId: string; requestId: string; traceId: string }): Promise<void> {
    if (!UUID_RE.test(input.channelId)) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');
    const deleted = await this.repository.deleteChannel(input.adminId, input.channelId);
    if (!deleted) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');
    await this.recordAudit(input.adminId, 'notifications.channel.deleted', input.channelId, input.requestId, input.traceId, {
      channelId: input.channelId,
    });
  }

  async testChannel(input: { adminId: string; channelId: string; requestId: string; traceId: string }): Promise<{ delivery: NotificationDeliveryRecord; result: NotificationSendResult }> {
    if (!UUID_RE.test(input.channelId)) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');
    const channel = await this.repository.getChannel(input.adminId, input.channelId);
    if (!channel) throw new ServiceError(404, 'NOT_FOUND', 'notification channel not found');

    const now = new Date().toISOString();
    const { delivery } = await this.repository.enqueueDelivery({
      adminId: input.adminId,
      channelId: channel.id,
      eventType: 'system.test',
      severity: 'info',
      dedupeKey: `test:${channel.id}:${createId()}`,
      title: `FishAgent 测试通知 · ${channel.name}`,
      bodyMarkdown: `通道类型：${channel.kind === 'wecom_app' ? '微工作台（企业微信插件）' : channel.kind === 'hermes_inbox' ? 'Hermes Weixin Gateway 收件箱' : 'Webhook'}\n发送时间：${now}\n如果您看到这条消息，说明微信/事件通知链路已连通。`,
      payload: { test: true, channelId: channel.id, channelKind: channel.kind, sentAt: now },
      status: channel.kind === 'hermes_inbox' ? 'pending' : 'processing',
    });

    const result = await this.dispatchNow(channel, delivery);
    const updatedList = await this.repository.listDeliveries(input.adminId, { channelId: channel.id, limit: 1 });
    const latest = updatedList.find((item) => item.id === delivery.id) ?? delivery;

    await this.recordAudit(input.adminId, 'notifications.channel.tested', channel.id, input.requestId, input.traceId, {
      kind: channel.kind,
      ok: result.ok,
      errorCode: result.errorCode ?? null,
    });

    return { delivery: latest, result };
  }

  async publishEvent(input: PublishNotificationEventInput): Promise<{ enqueued: number; deduplicated: number }> {
    const channels = await this.repository.listMatchingChannels(input.adminId, input.eventType, input.accountId);
    if (channels.length === 0) return { enqueued: 0, deduplicated: 0 };

    let enqueued = 0;
    let deduplicated = 0;
    const now = new Date();
    for (const channel of channels) {
      const nextAttemptAt = computeInitialDeliveryTime(channel.quietHours, input.severity, now);
      const outcome = await this.repository.enqueueDelivery({
        adminId: input.adminId,
        channelId: channel.id,
        eventType: input.eventType,
        severity: input.severity,
        dedupeKey: input.dedupeKey,
        title: input.title.slice(0, 200),
        bodyMarkdown: input.bodyMarkdown.slice(0, 4000),
        payload: input.payload ?? {},
        status: 'pending',
        nextAttemptAt,
      });
      if (outcome.deduplicated) deduplicated += 1;
      else enqueued += 1;
    }
    return { enqueued, deduplicated };
  }

  async publishAccountEvent(input: Omit<PublishNotificationEventInput, 'adminId'> & { accountId: string }): Promise<{ enqueued: number; deduplicated: number }> {
    const adminIds = await this.store.listAdminIds();
    const recipients: string[] = [];
    for (const adminId of adminIds) {
      if (await this.store.hasAccountScope(adminId, input.accountId)) recipients.push(adminId);
    }
    let enqueued = 0;
    let deduplicated = 0;
    for (const adminId of recipients) {
      const result = await this.publishEvent({ ...input, adminId });
      enqueued += result.enqueued;
      deduplicated += result.deduplicated;
    }
    return { enqueued, deduplicated };
  }

  async dispatchNow(channel: NotificationChannelRecord, delivery: NotificationDeliveryRecord): Promise<NotificationSendResult> {
    if (channel.kind === 'hermes_inbox') {
      return { ok: true, retryable: false, providerMessageId: `inbox:${delivery.id}` };
    }
    let secret: string | undefined;
    if (channel.secretCiphertext) {
      try {
        secret = decryptCredentialValue(channel.secretCiphertext, this.encryptionKey);
      } catch {
        const message = '通道密钥解密失败，请检查 CREDENTIAL_ENCRYPTION_KEY 或重新保存密钥';
        await this.repository.markDeliveryFailed(delivery.id, message);
        return { ok: false, retryable: false, errorCode: 'SECRET_DECRYPT_FAILED', errorMessage: message };
      }
    }
    const result = await this.adapters.send({ channel, delivery, secret });
    if (result.ok) {
      await this.repository.markDeliverySent(delivery.id, result.providerMessageId);
      return result;
    }
    const maxAttempts = 5;
    if (result.retryable && delivery.attemptCount < maxAttempts && delivery.eventType !== 'system.test') {
      const backoffSeconds = [5, 15, 45, 120, 300][Math.min(4, Math.max(0, delivery.attemptCount - 1))] ?? 300;
      const nextAttemptAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();
      await this.repository.markDeliveryRetry(delivery.id, nextAttemptAt, result.errorMessage ?? result.errorCode ?? 'send failed');
      return result;
    }
    await this.repository.markDeliveryFailed(delivery.id, result.errorMessage ?? result.errorCode ?? 'send failed');
    return result;
  }

  async listDeliveries(adminId: string, query: NotificationDeliveryQuery = {}): Promise<NotificationDeliveryRecord[]> {
    return this.repository.listDeliveries(adminId, query);
  }

  async pollInbox(adminId: string, input: { channelId?: string; limit?: number } = {}): Promise<NotificationDeliveryRecord[]> {
    if (input.channelId && !UUID_RE.test(input.channelId)) throw new ServiceError(422, 'VALIDATION_FAILED', 'invalid channelId');
    return this.repository.pollInbox(adminId, input);
  }

  async ackInbox(adminId: string, deliveryIds: string[]): Promise<number> {
    if (!Array.isArray(deliveryIds)) throw new ServiceError(422, 'VALIDATION_FAILED', 'deliveryIds must be an array');
    const clean = deliveryIds.map((item) => String(item).trim()).filter((item) => UUID_RE.test(item));
    return this.repository.ackInbox(adminId, clean);
  }

  async removeAccountReference(accountId: string): Promise<void> {
    await this.repository.removeAccountReference(accountId);
  }

  private async validateAccountIds(adminId: string, accountIds: string[] | undefined): Promise<string[] | undefined> {
    if (accountIds === undefined) return undefined;
    if (!Array.isArray(accountIds)) throw new ServiceError(422, 'VALIDATION_FAILED', 'accountIds must be an array');
    const unique = [...new Set(accountIds.map((item) => String(item).trim()).filter(Boolean))];
    for (const accountId of unique) {
      if (!UUID_RE.test(accountId)) throw new ServiceError(422, 'VALIDATION_FAILED', `invalid accountId: ${accountId}`);
      if (!(await this.store.hasAccountScope(adminId, accountId))) {
        throw new ServiceError(403, 'FORBIDDEN', `account scope required: ${accountId}`);
      }
    }
    return unique;
  }

  private async recordAudit(actorId: string, action: string, targetRef: string, requestId: string, traceId: string, payload: unknown): Promise<void> {
    await this.store.recordAudit({
      id: createId(),
      actorType: 'admin',
      actorId,
      action,
      targetRef,
      requestId,
      traceId,
      payloadDigest: digestJson(payload),
      createdAt: new Date().toISOString(),
    });
  }
}

export function isWithinQuietHours(quietHours: NotificationQuietHours | undefined, severity: NotificationSeverity, now = new Date()): { active: boolean; resumeAt?: string } {
  if (!quietHours) return { active: false };
  const bypass = new Set<string>(quietHours.bypassSeverities ?? ['critical']);
  if (bypass.has(severity)) return { active: false };

  const startMinutes = parseHhmm(quietHours.start);
  const endMinutes = parseHhmm(quietHours.end);
  if (startMinutes === undefined || endMinutes === undefined || startMinutes === endMinutes) return { active: false };

  const tz = quietHours.timezone || 'Asia/Shanghai';
  const currentMinutes = minutesInTimeZone(now, tz);
  const inWindow = startMinutes < endMinutes
    ? currentMinutes >= startMinutes && currentMinutes < endMinutes
    : currentMinutes >= startMinutes || currentMinutes < endMinutes;
  if (!inWindow) return { active: false };

  let deltaMinutes = endMinutes - currentMinutes;
  if (deltaMinutes <= 0) deltaMinutes += 24 * 60;
  return { active: true, resumeAt: new Date(now.getTime() + deltaMinutes * 60_000).toISOString() };
}

function computeInitialDeliveryTime(quietHours: NotificationQuietHours | undefined, severity: NotificationSeverity, now: Date): string {
  const quiet = isWithinQuietHours(quietHours, severity, now);
  return quiet.active && quiet.resumeAt ? quiet.resumeAt : now.toISOString();
}

function parseHhmm(value: string): number | undefined {
  const match = HHMM_RE.exec(String(value ?? '').trim());
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

function minutesInTimeZone(date: Date, timeZone: string): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(date);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0') % 24;
    const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0');
    return hour * 60 + minute;
  } catch {
    return ((date.getUTCHours() + 8) % 24) * 60 + date.getUTCMinutes();
  }
}

function normalizeChannelName(value: string): string {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'channel name must be between 1 and 80 characters');
  }
  return trimmed;
}

function normalizeChannelKind(value: string): NotificationChannelKind {
  const trimmed = String(value ?? '').trim();
  if (!NOTIFICATION_CHANNEL_KIND_SET.has(trimmed)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `unsupported channel kind: ${trimmed}`);
  }
  return trimmed as NotificationChannelKind;
}

function normalizeEventTypes(values: string[]): NotificationEventType[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'at least one eventType must be selected');
  }
  const unique = [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
  if (unique.length === 0) throw new ServiceError(422, 'VALIDATION_FAILED', 'at least one eventType must be selected');
  for (const eventType of unique) {
    if (!NOTIFICATION_EVENT_TYPE_SET.has(eventType)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `unsupported eventType: ${eventType}`);
    }
  }
  return unique as NotificationEventType[];
}

function normalizeChannelConfig(kind: NotificationChannelKind, raw: Record<string, unknown>): Record<string, unknown> {
  if (kind === 'wecom_app') {
    const corpId = String(raw.corpId ?? '').trim();
    const agentId = Number(raw.agentId);
    const toUser = String(raw.toUser ?? '@all').trim() || '@all';
    const msgType = String(raw.msgType ?? 'news').trim();
    const apiBaseUrl = typeof raw.apiBaseUrl === 'string' && raw.apiBaseUrl.trim() ? raw.apiBaseUrl.trim() : undefined;
    if (!corpId || corpId.length > 128) throw new ServiceError(422, 'VALIDATION_FAILED', '微工作台 corpId 不能为空');
    if (!Number.isInteger(agentId) || agentId <= 0) throw new ServiceError(422, 'VALIDATION_FAILED', '微工作台 agentId 必须为正整数');
    if (!['news', 'textcard', 'markdown', 'text'].includes(msgType)) throw new ServiceError(422, 'VALIDATION_FAILED', 'unsupported wecom msgType');
    if (apiBaseUrl) {
      let parsed: URL;
      try { parsed = new URL(apiBaseUrl); } catch { throw new ServiceError(422, 'VALIDATION_FAILED', 'apiBaseUrl 无效'); }
      if (!['http:', 'https:'].includes(parsed.protocol)) throw new ServiceError(422, 'VALIDATION_FAILED', 'apiBaseUrl 仅支持 http/https');
    }
    return { corpId, agentId, toUser, msgType, ...(apiBaseUrl ? { apiBaseUrl } : {}) };
  }
  if (kind === 'webhook') {
    const url = String(raw.url ?? '').trim();
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new ServiceError(422, 'VALIDATION_FAILED', 'Webhook URL 无效'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new ServiceError(422, 'VALIDATION_FAILED', 'Webhook 仅支持 http/https');
    const timeoutMs = raw.timeoutMs === undefined ? 10_000 : Number(raw.timeoutMs);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 30_000) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'Webhook timeoutMs 必须在 1000 到 30000 之间');
    }
    return { url, timeoutMs, allowPrivateNetwork: raw.allowPrivateNetwork === true };
  }
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 100) : undefined;
  return label ? { label } : {};
}

function normalizeQuietHours(input: NotificationQuietHours): NotificationQuietHours {
  const timezone = String(input.timezone ?? 'Asia/Shanghai').trim() || 'Asia/Shanghai';
  const start = String(input.start ?? '').trim();
  const end = String(input.end ?? '').trim();
  if (!HHMM_RE.test(start) || !HHMM_RE.test(end)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'quietHours start/end 必须为 HH:mm 格式');
  }
  const bypass = Array.isArray(input.bypassSeverities)
    ? input.bypassSeverities.map((item) => String(item).trim()).filter((item) => SEVERITY_SET.has(item)) as NotificationSeverity[]
    : (['critical'] as NotificationSeverity[]);
  return { timezone, start, end, bypassSeverities: bypass };
}
