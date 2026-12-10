import { randomBytes } from 'node:crypto';
import type { AccountScopeRecord, AdminRecord, Store } from './domain.js';
import {
  API_KEY_SCOPE_SET,
  toApiKeyPublicView,
  type ApiKeyPublicView,
  type ApiKeyScope,
  type CreateApiKeyInput,
  type UpdateApiKeyInput,
} from './api-key-domain.js';
import type { ApiKeyRepository } from './api-key-repository.js';
import { actorInviteAccess } from './invite-access.js';
import { createId, digestJson, sha256 } from './security.js';
import { ServiceError } from './services.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RAW_KEY_RE = /^fa_live_[0-9a-f]{8}_[A-Za-z0-9_-]{32,128}$/;

export interface ApiKeyRateLimiter {
  consume(keyId: string, limitPerMinute: number, nowMs?: number): Promise<{ allowed: boolean; retryAfterSeconds: number; remaining: number }>;
}

export class MemoryApiKeyRateLimiter implements ApiKeyRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  async consume(keyId: string, limitPerMinute: number, nowMs = Date.now()) {
    const windowStart = nowMs - 60_000;
    const timestamps = (this.buckets.get(keyId) ?? []).filter((ts) => ts > windowStart);
    if (timestamps.length >= limitPerMinute) {
      const oldest = timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
      this.buckets.set(keyId, timestamps);
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }
    timestamps.push(nowMs);
    this.buckets.set(keyId, timestamps);
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, limitPerMinute - timestamps.length) };
  }
}

export interface RedisLike {
  incr(key: string): Promise<number>;
  pexpire(key: string, milliseconds: number): Promise<number>;
  pttl(key: string): Promise<number>;
}

export class RedisApiKeyRateLimiter implements ApiKeyRateLimiter {
  private readonly fallback = new MemoryApiKeyRateLimiter();

  constructor(private readonly redis?: RedisLike) {}

  async consume(keyId: string, limitPerMinute: number, nowMs = Date.now()) {
    if (!this.redis) return this.fallback.consume(keyId, limitPerMinute, nowMs);
    const minuteBucket = Math.floor(nowMs / 60_000);
    const redisKey = `fishagent:ratelimit:apikey:${keyId}:${minuteBucket}`;
    try {
      const count = await this.redis.incr(redisKey);
      if (count === 1) await this.redis.pexpire(redisKey, 65_000);
      if (count > limitPerMinute) {
        const ttlMs = await this.redis.pttl(redisKey);
        const retryAfterSeconds = Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : 60_000) / 1000));
        return { allowed: false, retryAfterSeconds, remaining: 0 };
      }
      return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, limitPerMinute - count) };
    } catch {
      return this.fallback.consume(keyId, limitPerMinute, nowMs);
    }
  }
}

export interface AuthenticatedApiKey {
  admin: AdminRecord;
  keyId: string;
  keyPrefix: string;
  scopes: ReadonlySet<ApiKeyScope>;
  restrictedAccountIds?: ReadonlySet<string>;
  accountScopes: AccountScopeRecord[];
  rateLimitRpm: number;
}

export class ApiKeyService {
  constructor(
    private readonly repository: ApiKeyRepository,
    private readonly store: Store,
    private readonly rateLimiter: ApiKeyRateLimiter = new MemoryApiKeyRateLimiter(),
  ) {}

  async list(adminId: string): Promise<ApiKeyPublicView[]> {
    const items = await this.repository.listByAdmin(adminId);
    return items.map(toApiKeyPublicView);
  }

  async create(input: CreateApiKeyInput): Promise<{ apiKey: ApiKeyPublicView; secret: string }> {
    const name = normalizeName(input.name);
    const scopes = normalizeScopes(input.scopes);
    const rateLimitRpm = normalizeRateLimitRpm(input.rateLimitRpm ?? 120);
    const accountIds = await this.validateAccountIds(input.adminId, input.accountIds);
    const expiresAt = normalizeExpiry(input.expiresAt, input.expiresInDays);

    const prefixHex = randomBytes(4).toString('hex');
    const secretPart = randomBytes(32).toString('base64url');
    const rawKey = `fa_live_${prefixHex}_${secretPart}`;
    const keyPrefix = `fa_live_${prefixHex}`;

    const created = await this.repository.create({
      adminId: input.adminId,
      name,
      keyPrefix,
      keyHash: sha256(rawKey),
      scopes,
      accountIds,
      rateLimitRpm,
      expiresAt,
    });

    await this.recordAudit(input.adminId, 'auth.api_key.created', created.id, input.requestId, input.traceId, {
      keyPrefix: created.keyPrefix,
      scopes: created.scopes,
      accountIds: created.accountIds ?? null,
      rateLimitRpm: created.rateLimitRpm,
      expiresAt: created.expiresAt ?? null,
    });

    return { apiKey: toApiKeyPublicView(created), secret: rawKey };
  }

  async update(input: UpdateApiKeyInput): Promise<ApiKeyPublicView> {
    if (!UUID_RE.test(input.keyId)) throw new ServiceError(404, 'NOT_FOUND', 'api key not found');
    const existing = await this.repository.getById(input.adminId, input.keyId);
    if (!existing) throw new ServiceError(404, 'NOT_FOUND', 'api key not found');
    if (existing.status !== 'active') throw new ServiceError(409, 'CONFLICT', 'revoked api key cannot be updated');

    const name = input.name !== undefined ? normalizeName(input.name) : undefined;
    const scopes = input.scopes !== undefined ? normalizeScopes(input.scopes) : undefined;
    const rateLimitRpm = input.rateLimitRpm !== undefined ? normalizeRateLimitRpm(input.rateLimitRpm) : undefined;
    const accountIds = input.accountIds === null
      ? null
      : input.accountIds !== undefined
        ? await this.validateAccountIds(input.adminId, input.accountIds)
        : undefined;
    const expiresAt = input.expiresAt === null
      ? null
      : input.expiresAt !== undefined
        ? normalizeExpiry(input.expiresAt, undefined)
        : undefined;

    const updated = await this.repository.update(input.adminId, input.keyId, {
      name,
      scopes,
      accountIds,
      rateLimitRpm,
      expiresAt,
    });
    if (!updated) throw new ServiceError(404, 'NOT_FOUND', 'api key not found');

    await this.recordAudit(input.adminId, 'auth.api_key.updated', updated.id, input.requestId, input.traceId, {
      keyPrefix: updated.keyPrefix,
      scopes: updated.scopes,
      accountIds: updated.accountIds ?? null,
      rateLimitRpm: updated.rateLimitRpm,
      expiresAt: updated.expiresAt ?? null,
    });

    return toApiKeyPublicView(updated);
  }

  async revoke(input: { adminId: string; keyId: string; requestId: string; traceId: string }): Promise<ApiKeyPublicView> {
    if (!UUID_RE.test(input.keyId)) throw new ServiceError(404, 'NOT_FOUND', 'api key not found');
    const revoked = await this.repository.revoke(input.adminId, input.keyId);
    if (!revoked) throw new ServiceError(404, 'NOT_FOUND', 'api key not found');

    await this.recordAudit(input.adminId, 'auth.api_key.revoked', revoked.id, input.requestId, input.traceId, {
      keyPrefix: revoked.keyPrefix,
    });

    return toApiKeyPublicView(revoked);
  }

  async authenticateBearer(rawToken: string, clientIp?: string): Promise<AuthenticatedApiKey> {
    const trimmed = rawToken.trim();
    if (!RAW_KEY_RE.test(trimmed)) {
      throw new ServiceError(401, 'API_KEY_INVALID', 'api key is invalid');
    }
    const record = await this.repository.findByHash(sha256(trimmed));
    if (!record || record.status !== 'active') {
      throw new ServiceError(401, 'API_KEY_INVALID', 'api key is invalid or revoked');
    }
    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) {
      throw new ServiceError(401, 'API_KEY_EXPIRED', 'api key has expired');
    }

    const admin = await this.store.findAdminById(record.adminId);
    if (!admin || admin.status !== 'active') {
      throw new ServiceError(401, 'API_KEY_INVALID', 'api key owner unavailable');
    }
    const inviteAccess = await actorInviteAccess(this.store, admin);
    if (inviteAccess !== 'active') {
      throw new ServiceError(403, `INVITE_ACCESS_${inviteAccess.toUpperCase()}`, 'account invite authorization is inactive');
    }

    const limit = await this.rateLimiter.consume(record.id, record.rateLimitRpm);
    if (!limit.allowed) {
      throw new ServiceError(429, 'RATE_LIMITED', 'api key rate limit exceeded', { retryAfterSeconds: limit.retryAfterSeconds });
    }

    const userScopes = await this.store.listScopes(admin.id);
    const restrictedAccountIds = record.accountIds !== undefined ? new Set(record.accountIds) : undefined;
    const effectiveAccountScopes = restrictedAccountIds
      ? userScopes.filter((scope) => restrictedAccountIds.has(scope.accountId))
      : userScopes;

    void this.repository.touchUsage(record.id, new Date().toISOString(), clientIp).catch(() => undefined);

    return {
      admin,
      keyId: record.id,
      keyPrefix: record.keyPrefix,
      scopes: new Set(record.scopes),
      restrictedAccountIds,
      accountScopes: effectiveAccountScopes,
      rateLimitRpm: record.rateLimitRpm,
    };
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

export function extractBearerToken(authorizationHeader: string | undefined): string | undefined {
  if (!authorizationHeader) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  return match?.[1]?.trim() || undefined;
}

function normalizeName(value: string): string {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length < 1 || trimmed.length > 80) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'api key name must be between 1 and 80 characters');
  }
  return trimmed;
}

function normalizeScopes(scopes: string[]): ApiKeyScope[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'at least one api key scope is required');
  }
  const unique = [...new Set(scopes.map((item) => String(item).trim()).filter(Boolean))];
  if (unique.length === 0) throw new ServiceError(422, 'VALIDATION_FAILED', 'at least one api key scope is required');
  for (const scope of unique) {
    if (!API_KEY_SCOPE_SET.has(scope)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', `unsupported api key scope: ${scope}`);
    }
  }
  return unique as ApiKeyScope[];
}

function normalizeRateLimitRpm(value: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 10 || parsed > 1200) {
    throw new ServiceError(422, 'VALIDATION_FAILED', 'rateLimitRpm must be an integer between 10 and 1200');
  }
  return parsed;
}

function normalizeExpiry(expiresAt: string | undefined, expiresInDays: number | undefined): string | undefined {
  if (expiresAt !== undefined && expiresAt !== '') {
    const ms = Date.parse(expiresAt);
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'expiresAt must be a valid future ISO timestamp');
    }
    return new Date(ms).toISOString();
  }
  if (expiresInDays !== undefined) {
    const days = Number(expiresInDays);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'expiresInDays must be between 1 and 3650');
    }
    return new Date(Date.now() + Math.trunc(days) * 86_400_000).toISOString();
  }
  return undefined;
}
