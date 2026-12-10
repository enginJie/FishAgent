import type { ApiKeyRecord, ApiKeyScope } from './api-key-domain.js';
import { createId } from './security.js';

export interface CreateApiKeyRow {
  adminId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: ApiKeyScope[];
  accountIds?: string[];
  rateLimitRpm: number;
  expiresAt?: string;
}

export interface UpdateApiKeyRow {
  name?: string;
  scopes?: ApiKeyScope[];
  accountIds?: string[] | null;
  rateLimitRpm?: number;
  expiresAt?: string | null;
}

export interface ApiKeyRepository {
  create(input: CreateApiKeyRow): Promise<ApiKeyRecord>;
  listByAdmin(adminId: string): Promise<ApiKeyRecord[]>;
  getById(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined>;
  findByHash(keyHash: string): Promise<ApiKeyRecord | undefined>;
  update(adminId: string, keyId: string, patch: UpdateApiKeyRow): Promise<ApiKeyRecord | undefined>;
  revoke(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined>;
  touchUsage(keyId: string, usedAt: string, ip?: string): Promise<void>;
  removeAccountReference(accountId: string): Promise<void>;
}

export class MemoryApiKeyRepository implements ApiKeyRepository {
  private readonly rows = new Map<string, ApiKeyRecord>();
  private readonly byHash = new Map<string, string>();

  async create(input: CreateApiKeyRow): Promise<ApiKeyRecord> {
    const now = new Date().toISOString();
    const record: ApiKeyRecord = {
      id: createId(),
      adminId: input.adminId,
      name: input.name,
      keyPrefix: input.keyPrefix,
      keyHash: input.keyHash,
      scopes: [...input.scopes],
      accountIds: input.accountIds ? [...input.accountIds] : undefined,
      rateLimitRpm: input.rateLimitRpm,
      status: 'active',
      expiresAt: input.expiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.rows.set(record.id, record);
    this.byHash.set(record.keyHash, record.id);
    return structuredClone(record);
  }

  async listByAdmin(adminId: string): Promise<ApiKeyRecord[]> {
    return [...this.rows.values()]
      .filter((row) => row.adminId === adminId)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((row) => structuredClone(row));
  }

  async getById(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined> {
    const row = this.rows.get(keyId);
    return row && row.adminId === adminId ? structuredClone(row) : undefined;
  }

  async findByHash(keyHash: string): Promise<ApiKeyRecord | undefined> {
    const id = this.byHash.get(keyHash);
    if (!id) return undefined;
    const row = this.rows.get(id);
    return row ? structuredClone(row) : undefined;
  }

  async update(adminId: string, keyId: string, patch: UpdateApiKeyRow): Promise<ApiKeyRecord | undefined> {
    const current = this.rows.get(keyId);
    if (!current || current.adminId !== adminId || current.status !== 'active') return undefined;
    const updated: ApiKeyRecord = {
      ...current,
      name: patch.name !== undefined ? patch.name : current.name,
      scopes: patch.scopes !== undefined ? [...patch.scopes] : current.scopes,
      accountIds: patch.accountIds === null ? undefined : patch.accountIds !== undefined ? [...patch.accountIds] : current.accountIds,
      rateLimitRpm: patch.rateLimitRpm !== undefined ? patch.rateLimitRpm : current.rateLimitRpm,
      expiresAt: patch.expiresAt === null ? undefined : patch.expiresAt !== undefined ? patch.expiresAt : current.expiresAt,
      updatedAt: new Date().toISOString(),
    };
    this.rows.set(keyId, updated);
    return structuredClone(updated);
  }

  async revoke(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined> {
    const current = this.rows.get(keyId);
    if (!current || current.adminId !== adminId) return undefined;
    if (current.status === 'revoked') return structuredClone(current);
    const now = new Date().toISOString();
    const updated: ApiKeyRecord = { ...current, status: 'revoked', revokedAt: now, updatedAt: now };
    this.rows.set(keyId, updated);
    return structuredClone(updated);
  }

  async touchUsage(keyId: string, usedAt: string, ip?: string): Promise<void> {
    const current = this.rows.get(keyId);
    if (!current) return;
    this.rows.set(keyId, { ...current, lastUsedAt: usedAt, lastUsedIp: ip ?? current.lastUsedIp });
  }

  async removeAccountReference(accountId: string): Promise<void> {
    for (const [id, row] of this.rows.entries()) {
      if (!row.accountIds || !row.accountIds.includes(accountId)) continue;
      const next = row.accountIds.filter((item) => item !== accountId);
      this.rows.set(id, { ...row, accountIds: next, updatedAt: new Date().toISOString() });
    }
  }
}
