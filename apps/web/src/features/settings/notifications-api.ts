interface Transport {
  get<T>(path: string): Promise<T>;
  post?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  delete?<T>(path: string, init?: RequestInit): Promise<T>;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T | null;
  message?: string | null;
  error?: { code?: string };
}

function unwrap<T>(payload: T | ApiEnvelope<T>): T {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
    const envelope = payload as ApiEnvelope<T>;
    if (!envelope.success || envelope.data === null) throw new Error(envelope.message ?? envelope.error?.code ?? 'NOTIFICATION_REQUEST_FAILED');
    return envelope.data;
  }
  return payload as T;
}

export type NotificationChannelKindVM = 'wecom_app' | 'hermes_inbox' | 'webhook';

export const NOTIFICATION_EVENT_OPTIONS = [
  { value: 'market.deal_found', label: '低价捡漏命中' },
  { value: 'market.price_drop', label: '盯盘单品降价' },
  { value: 'account.risk', label: '账号风控 / 掉线告警' },
  { value: 'auto_reply.handoff', label: 'AI 客服转人工' },
  { value: 'auto_reply.price_floor_blocked', label: 'AI 报价触碰底价红线拦截' },
  { value: 'buyer.risk_blocked', label: '买家黑/灰名单拦截自动发货或客服' },
  { value: 'coupon.low_stock', label: '虚拟卡密低库存 / 耗尽预警' },
  { value: 'ops.daily_digest', label: '微信定时经营日报 / 周报' },
  { value: 'ops.listing_growth', label: '滞销调价建议 / 流量运营熔断' },
  { value: 'delivery.failed', label: '订单发货异常' },
] as const;

export interface NotificationQuietHoursVM {
  timezone: string;
  start: string;
  end: string;
  bypassSeverities?: Array<'info' | 'warning' | 'high' | 'critical'>;
}

export interface NotificationChannelVM {
  id: string;
  adminId: string;
  name: string;
  kind: NotificationChannelKindVM;
  enabled: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  eventTypes: string[];
  accountIds?: string[];
  quietHours?: NotificationQuietHoursVM;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDeliveryVM {
  id: string;
  adminId: string;
  channelId: string;
  channelKind?: NotificationChannelKindVM;
  channelName?: string;
  eventType: string;
  severity: 'info' | 'warning' | 'high' | 'critical';
  dedupeKey: string;
  title: string;
  bodyMarkdown: string;
  status: 'pending' | 'processing' | 'sent' | 'consumed' | 'failed' | 'suppressed';
  attemptCount: number;
  lastError?: string;
  providerMessageId?: string;
  consumedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationsApi {
  listChannels(): Promise<{ items: NotificationChannelVM[] }>;
  createChannel(input: {
    name: string;
    kind: NotificationChannelKindVM;
    enabled?: boolean;
    config: Record<string, unknown>;
    secret?: string;
    eventTypes: string[];
    accountIds?: string[];
    quietHours?: NotificationQuietHoursVM | null;
  }): Promise<{ channel: NotificationChannelVM }>;
  updateChannel(input: {
    channelId: string;
    name?: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    secret?: string | null;
    eventTypes?: string[];
    accountIds?: string[] | null;
    quietHours?: NotificationQuietHoursVM | null;
  }): Promise<{ channel: NotificationChannelVM }>;
  deleteChannel(channelId: string): Promise<{ deleted: true }>;
  testChannel(channelId: string): Promise<{
    delivery: NotificationDeliveryVM;
    result: { ok: boolean; errorCode?: string; errorMessage?: string; providerMessageId?: string };
  }>;
  listDeliveries(limit?: number): Promise<{ items: NotificationDeliveryVM[] }>;
}

export function createNotificationsApi(transport: Transport): NotificationsApi {
  return {
    async listChannels() {
      return unwrap(await transport.get<{ items: NotificationChannelVM[] } | ApiEnvelope<{ items: NotificationChannelVM[] }>>('/api/v1/notifications/channels'));
    },
    async createChannel(input) {
      if (!transport.post) throw new Error('NOTIFICATION_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post<{ channel: NotificationChannelVM } | ApiEnvelope<{ channel: NotificationChannelVM }>>('/api/v1/notifications/channels', input));
    },
    async updateChannel(input) {
      if (!transport.patch) throw new Error('NOTIFICATION_MUTATION_UNAVAILABLE');
      const { channelId, ...patch } = input;
      return unwrap(await transport.patch<{ channel: NotificationChannelVM } | ApiEnvelope<{ channel: NotificationChannelVM }>>(`/api/v1/notifications/channels/${encodeURIComponent(channelId)}`, patch));
    },
    async deleteChannel(channelId) {
      if (!transport.delete) throw new Error('NOTIFICATION_MUTATION_UNAVAILABLE');
      return unwrap(await transport.delete<{ deleted: true } | ApiEnvelope<{ deleted: true }>>(`/api/v1/notifications/channels/${encodeURIComponent(channelId)}`));
    },
    async testChannel(channelId) {
      if (!transport.post) throw new Error('NOTIFICATION_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post<{ delivery: NotificationDeliveryVM; result: { ok: boolean; errorCode?: string; errorMessage?: string; providerMessageId?: string } } | ApiEnvelope<{ delivery: NotificationDeliveryVM; result: { ok: boolean; errorCode?: string; errorMessage?: string; providerMessageId?: string } }>>(`/api/v1/notifications/channels/${encodeURIComponent(channelId)}/test`, {}));
    },
    async listDeliveries(limit = 30) {
      return unwrap(await transport.get<{ items: NotificationDeliveryVM[] } | ApiEnvelope<{ items: NotificationDeliveryVM[] }>>(`/api/v1/notifications/deliveries?limit=${encodeURIComponent(String(limit))}`));
    },
  };
}

export function createMockNotificationsApi(): NotificationsApi {
  let channels: NotificationChannelVM[] = [];
  let deliveries: NotificationDeliveryVM[] = [];
  return {
    async listChannels() {
      return { items: channels.map((item) => ({ ...item })) };
    },
    async createChannel(input) {
      const now = new Date().toISOString();
      const channel: NotificationChannelVM = {
        id: crypto.randomUUID(),
        adminId: 'mock-admin',
        name: input.name.trim(),
        kind: input.kind,
        enabled: input.enabled ?? true,
        config: { ...input.config },
        hasSecret: Boolean(input.secret),
        eventTypes: [...input.eventTypes],
        accountIds: input.accountIds,
        quietHours: input.quietHours ?? undefined,
        createdAt: now,
        updatedAt: now,
      };
      channels = [channel, ...channels];
      return { channel };
    },
    async updateChannel(input) {
      const target = channels.find((item) => item.id === input.channelId);
      if (!target) throw new Error('通知渠道不存在');
      const updated: NotificationChannelVM = {
        ...target,
        name: input.name ?? target.name,
        enabled: input.enabled ?? target.enabled,
        config: input.config ? { ...target.config, ...input.config } : target.config,
        hasSecret: input.secret === null ? false : input.secret ? true : target.hasSecret,
        eventTypes: input.eventTypes ?? target.eventTypes,
        quietHours: input.quietHours === null ? undefined : input.quietHours ?? target.quietHours,
        updatedAt: new Date().toISOString(),
      };
      channels = channels.map((item) => (item.id === input.channelId ? updated : item));
      return { channel: updated };
    },
    async deleteChannel(channelId) {
      channels = channels.filter((item) => item.id !== channelId);
      return { deleted: true };
    },
    async testChannel(channelId) {
      const target = channels.find((item) => item.id === channelId);
      if (!target) throw new Error('通知渠道不存在');
      const now = new Date().toISOString();
      const delivery: NotificationDeliveryVM = {
        id: crypto.randomUUID(),
        adminId: 'mock-admin',
        channelId,
        channelKind: target.kind,
        channelName: target.name,
        eventType: 'system.test',
        severity: 'info',
        dedupeKey: `test:${now}`,
        title: `FishAgent 测试通知 · ${target.name}`,
        bodyMarkdown: '模拟发送成功',
        status: target.kind === 'hermes_inbox' ? 'pending' : 'sent',
        attemptCount: 1,
        createdAt: now,
        updatedAt: now,
      };
      deliveries = [delivery, ...deliveries];
      return { delivery, result: { ok: true, providerMessageId: 'mock-msg-id' } };
    },
    async listDeliveries(limit = 30) {
      return { items: deliveries.slice(0, limit) };
    },
  };
}
