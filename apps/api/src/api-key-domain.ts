export const API_KEY_SCOPES = [
  'accounts:read',
  'products:read',
  'products:write',
  'orders:read',
  'orders:write',
  'coupons:read',
  'coupons:write',
  'messages:read',
  'messages:write',
  'analytics:read',
  'market:read',
  'market:write',
  'market:engage',
  'notifications:read',
  'notifications:write',
  'ops:read',
  'ops:write',
  'workspace:run',
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export const API_KEY_SCOPE_SET: ReadonlySet<string> = new Set(API_KEY_SCOPES);

export type ApiKeyStatus = 'active' | 'revoked';

export interface ApiKeyRecord {
  id: string;
  adminId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: ApiKeyScope[];
  accountIds?: string[];
  rateLimitRpm: number;
  status: ApiKeyStatus;
  expiresAt?: string;
  lastUsedAt?: string;
  lastUsedIp?: string;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export type ApiKeyPublicView = Omit<ApiKeyRecord, 'keyHash'>;

export interface CreateApiKeyInput {
  adminId: string;
  name: string;
  scopes: string[];
  accountIds?: string[];
  rateLimitRpm?: number;
  expiresInDays?: number;
  expiresAt?: string;
  requestId: string;
  traceId: string;
}

export interface UpdateApiKeyInput {
  adminId: string;
  keyId: string;
  name?: string;
  scopes?: string[];
  accountIds?: string[] | null;
  rateLimitRpm?: number;
  expiresAt?: string | null;
  requestId: string;
  traceId: string;
}

export function toApiKeyPublicView(record: ApiKeyRecord): ApiKeyPublicView {
  const { keyHash: _keyHash, ...rest } = record;
  return { ...rest, scopes: [...rest.scopes], ...(rest.accountIds ? { accountIds: [...rest.accountIds] } : {}) };
}
