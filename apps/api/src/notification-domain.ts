export const NOTIFICATION_CHANNEL_KINDS = ['wecom_app', 'hermes_inbox', 'webhook'] as const;
export type NotificationChannelKind = (typeof NOTIFICATION_CHANNEL_KINDS)[number];
export const NOTIFICATION_CHANNEL_KIND_SET: ReadonlySet<string> = new Set(NOTIFICATION_CHANNEL_KINDS);

export const NOTIFICATION_EVENT_TYPES = [
  'market.deal_found',
  'market.price_drop',
  'account.risk',
  'auto_reply.handoff',
  'auto_reply.price_floor_blocked',
  'buyer.risk_blocked',
  'coupon.low_stock',
  'ops.daily_digest',
  'ops.listing_growth',
  'delivery.failed',
  'system.test',
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];
export const NOTIFICATION_EVENT_TYPE_SET: ReadonlySet<string> = new Set(NOTIFICATION_EVENT_TYPES);

export const NOTIFICATION_SEVERITIES = ['info', 'warning', 'high', 'critical'] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export type NotificationDeliveryStatus = 'pending' | 'processing' | 'sent' | 'consumed' | 'failed' | 'suppressed';

export interface NotificationQuietHours {
  timezone: string;
  start: string; // HH:mm
  end: string;   // HH:mm
  bypassSeverities?: NotificationSeverity[];
}

export interface WecomAppChannelConfig {
  corpId: string;
  agentId: number;
  toUser: string;
  msgType: 'news' | 'textcard' | 'markdown' | 'text';
  apiBaseUrl?: string;
}

export interface HermesInboxChannelConfig {
  label?: string;
}

export interface WebhookChannelConfig {
  url: string;
  timeoutMs?: number;
  allowPrivateNetwork?: boolean;
}

export type NotificationChannelConfig =
  | WecomAppChannelConfig
  | HermesInboxChannelConfig
  | WebhookChannelConfig
  | Record<string, unknown>;

export interface NotificationChannelRecord {
  id: string;
  adminId: string;
  name: string;
  kind: NotificationChannelKind;
  enabled: boolean;
  config: Record<string, unknown>;
  secretCiphertext?: string;
  eventTypes: NotificationEventType[];
  accountIds?: string[];
  quietHours?: NotificationQuietHours;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationChannelPublicView {
  id: string;
  adminId: string;
  name: string;
  kind: NotificationChannelKind;
  enabled: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  eventTypes: NotificationEventType[];
  accountIds?: string[];
  quietHours?: NotificationQuietHours;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDeliveryRecord {
  id: string;
  adminId: string;
  channelId: string;
  channelKind?: NotificationChannelKind;
  channelName?: string;
  eventType: NotificationEventType;
  severity: NotificationSeverity;
  dedupeKey: string;
  title: string;
  bodyMarkdown: string;
  payload: Record<string, unknown>;
  status: NotificationDeliveryStatus;
  attemptCount: number;
  nextAttemptAt: string;
  lastError?: string;
  providerMessageId?: string;
  consumedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublishNotificationEventInput {
  adminId: string;
  eventType: NotificationEventType;
  severity: NotificationSeverity;
  dedupeKey: string;
  title: string;
  bodyMarkdown: string;
  accountId?: string;
  payload?: Record<string, unknown>;
}

export function toNotificationChannelPublicView(record: NotificationChannelRecord): NotificationChannelPublicView {
  return {
    id: record.id,
    adminId: record.adminId,
    name: record.name,
    kind: record.kind,
    enabled: record.enabled,
    config: structuredClone(record.config),
    hasSecret: Boolean(record.secretCiphertext),
    eventTypes: [...record.eventTypes],
    ...(record.accountIds ? { accountIds: [...record.accountIds] } : {}),
    ...(record.quietHours ? { quietHours: structuredClone(record.quietHours) } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
