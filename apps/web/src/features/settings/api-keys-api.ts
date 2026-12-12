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
    if (!envelope.success || envelope.data === null) throw new Error(envelope.message ?? envelope.error?.code ?? 'API_KEY_REQUEST_FAILED');
    return envelope.data;
  }
  return payload as T;
}

export const API_KEY_SCOPE_OPTIONS = [
  { value: 'accounts:read', label: '账号只读', group: '店铺与客服' },
  { value: 'analytics:read', label: '仪表盘与动态只读', group: '店铺与客服' },
  { value: 'products:read', label: '商品只读', group: '店铺与客服' },
  { value: 'products:write', label: '商品写入', group: '店铺与客服' },
  { value: 'orders:read', label: '订单只读', group: '店铺与客服' },
  { value: 'orders:write', label: '订单发货/写入', group: '店铺与客服' },
  { value: 'coupons:read', label: '卡券只读', group: '店铺与客服' },
  { value: 'coupons:write', label: '卡券写入', group: '店铺与客服' },
  { value: 'messages:read', label: '消息只读', group: '店铺与客服' },
  { value: 'messages:write', label: '消息发送', group: '店铺与客服' },
  { value: 'notifications:read', label: '通知收件箱读取', group: '微信与通知' },
  { value: 'notifications:write', label: '通知确认与配置', group: '微信与通知' },
  { value: 'market:read', label: '选品与历史价只读', group: '选品与盯盘' },
  { value: 'market:write', label: '监控规则管理', group: '选品与盯盘' },
  { value: 'market:engage', label: '捡漏首条问询', group: '选品与盯盘' },
  { value: 'ops:read', label: '经营中心只读（风控/账本/日报）', group: '经营中心' },
  { value: 'ops:write', label: '经营中心写入（风控/账本/流量）', group: '经营中心' },
  { value: 'workspace:run', label: 'Workspace Agent 执行', group: 'AI 运营' },
] as const;

export type ApiKeyScopeOption = (typeof API_KEY_SCOPE_OPTIONS)[number]['value'];

export interface ApiKeyVM {
  id: string;
  adminId: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  accountIds?: string[];
  rateLimitRpm: number;
  status: 'active' | 'revoked';
  expiresAt?: string;
  lastUsedAt?: string;
  lastUsedIp?: string;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiKeysApi {
  list(): Promise<{ items: ApiKeyVM[] }>;
  create(input: {
    name: string;
    scopes: string[];
    accountIds?: string[];
    rateLimitRpm?: number;
    expiresInDays?: number;
  }): Promise<{ apiKey: ApiKeyVM; secret: string }>;
  update(input: {
    keyId: string;
    name?: string;
    scopes?: string[];
    accountIds?: string[] | null;
    rateLimitRpm?: number;
  }): Promise<{ apiKey: ApiKeyVM }>;
  revoke(keyId: string): Promise<{ apiKey: ApiKeyVM; revoked: true }>;
}

export function createApiKeysApi(transport: Transport): ApiKeysApi {
  return {
    async list() {
      return unwrap(await transport.get<{ items: ApiKeyVM[] } | ApiEnvelope<{ items: ApiKeyVM[] }>>('/api/v1/auth/api-keys'));
    },
    async create(input) {
      if (!transport.post) throw new Error('API_KEY_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post<{ apiKey: ApiKeyVM; secret: string } | ApiEnvelope<{ apiKey: ApiKeyVM; secret: string }>>('/api/v1/auth/api-keys', input));
    },
    async update(input) {
      if (!transport.patch) throw new Error('API_KEY_MUTATION_UNAVAILABLE');
      const { keyId, ...patch } = input;
      return unwrap(await transport.patch<{ apiKey: ApiKeyVM } | ApiEnvelope<{ apiKey: ApiKeyVM }>>(`/api/v1/auth/api-keys/${encodeURIComponent(keyId)}`, patch));
    },
    async revoke(keyId) {
      if (!transport.delete) throw new Error('API_KEY_MUTATION_UNAVAILABLE');
      return unwrap(await transport.delete<{ apiKey: ApiKeyVM; revoked: true } | ApiEnvelope<{ apiKey: ApiKeyVM; revoked: true }>>(`/api/v1/auth/api-keys/${encodeURIComponent(keyId)}`));
    },
  };
}

export function createMockApiKeysApi(): ApiKeysApi {
  let rows: ApiKeyVM[] = [];
  return {
    async list() {
      return { items: rows.map((row) => ({ ...row, scopes: [...row.scopes] })) };
    },
    async create(input) {
      const now = new Date().toISOString();
      const prefix = `fa_live_${Math.random().toString(16).slice(2, 10).padEnd(8, '0')}`;
      const apiKey: ApiKeyVM = {
        id: crypto.randomUUID(),
        adminId: 'mock-admin',
        name: input.name.trim(),
        keyPrefix: prefix,
        scopes: [...input.scopes],
        accountIds: input.accountIds,
        rateLimitRpm: input.rateLimitRpm ?? 120,
        status: 'active',
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString() : undefined,
        createdAt: now,
        updatedAt: now,
      };
      rows = [apiKey, ...rows];
      return { apiKey, secret: `${prefix}_${'m'.repeat(43)}` };
    },
    async update(input) {
      const target = rows.find((item) => item.id === input.keyId);
      if (!target) throw new Error('API Key 不存在');
      const updated: ApiKeyVM = {
        ...target,
        name: input.name ?? target.name,
        scopes: input.scopes ?? target.scopes,
        accountIds: input.accountIds === null ? undefined : input.accountIds ?? target.accountIds,
        rateLimitRpm: input.rateLimitRpm ?? target.rateLimitRpm,
        updatedAt: new Date().toISOString(),
      };
      rows = rows.map((item) => (item.id === input.keyId ? updated : item));
      return { apiKey: updated };
    },
    async revoke(keyId) {
      const target = rows.find((item) => item.id === keyId);
      if (!target) throw new Error('API Key 不存在');
      const revoked: ApiKeyVM = { ...target, status: 'revoked', revokedAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      rows = rows.map((item) => (item.id === keyId ? revoked : item));
      return { apiKey: revoked, revoked: true };
    },
  };
}
