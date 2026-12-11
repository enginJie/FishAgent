import type { Pool } from 'pg';
import type { ApiKeyRecord, ApiKeyScope, ApiKeyStatus } from './api-key-domain.js';
import type { ApiKeyRepository, CreateApiKeyRow, UpdateApiKeyRow } from './api-key-repository.js';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function optionalIso(value: unknown): string | undefined {
  return value ? iso(value) : undefined;
}

function mapRow(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    keyHash: String(row.key_hash),
    scopes: Array.isArray(row.scopes) ? row.scopes.map((item) => String(item) as ApiKeyScope) : [],
    accountIds: Array.isArray(row.account_ids) ? row.account_ids.map((item) => String(item)) : undefined,
    rateLimitRpm: Number(row.rate_limit_rpm),
    status: String(row.status) as ApiKeyStatus,
    expiresAt: optionalIso(row.expires_at),
    lastUsedAt: optionalIso(row.last_used_at),
    lastUsedIp: typeof row.last_used_ip === 'string' ? row.last_used_ip : undefined,
    revokedAt: optionalIso(row.revoked_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export class PostgresApiKeyRepository implements ApiKeyRepository {
  constructor(private readonly pool: Pool) {}

  async create(input: CreateApiKeyRow): Promise<ApiKeyRecord> {
    const result = await this.pool.query(
      `insert into auth.api_keys (admin_id, name, key_prefix, key_hash, scopes, account_ids, rate_limit_rpm, expires_at)
       values ($1, $2, $3, $4, $5::text[], $6::uuid[], $7, $8::timestamptz)
       returning *`,
      [
        input.adminId,
        input.name,
        input.keyPrefix,
        input.keyHash,
        input.scopes,
        input.accountIds ?? null,
        input.rateLimitRpm,
        input.expiresAt ?? null,
      ],
    );
    return mapRow(result.rows[0]);
  }

  async listByAdmin(adminId: string): Promise<ApiKeyRecord[]> {
    const result = await this.pool.query(
      `select * from auth.api_keys where admin_id = $1 order by created_at desc`,
      [adminId],
    );
    return result.rows.map(mapRow);
  }

  async getById(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined> {
    const result = await this.pool.query(
      `select * from auth.api_keys where id = $1 and admin_id = $2`,
      [keyId, adminId],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : undefined;
  }

  async findByHash(keyHash: string): Promise<ApiKeyRecord | undefined> {
    const result = await this.pool.query(
      `select * from auth.api_keys where key_hash = $1`,
      [keyHash],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : undefined;
  }

  async update(adminId: string, keyId: string, patch: UpdateApiKeyRow): Promise<ApiKeyRecord | undefined> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [keyId, adminId];
    if (patch.name !== undefined) {
      params.push(patch.name);
      sets.push(`name = $${params.length}`);
    }
    if (patch.scopes !== undefined) {
      params.push(patch.scopes);
      sets.push(`scopes = $${params.length}::text[]`);
    }
    if (patch.accountIds !== undefined) {
      params.push(patch.accountIds);
      sets.push(`account_ids = $${params.length}::uuid[]`);
    }
    if (patch.rateLimitRpm !== undefined) {
      params.push(patch.rateLimitRpm);
      sets.push(`rate_limit_rpm = $${params.length}`);
    }
    if (patch.expiresAt !== undefined) {
      params.push(patch.expiresAt);
      sets.push(`expires_at = $${params.length}::timestamptz`);
    }
    const result = await this.pool.query(
      `update auth.api_keys set ${sets.join(', ')} where id = $1 and admin_id = $2 and status = 'active' returning *`,
      params,
    );
    return result.rows[0] ? mapRow(result.rows[0]) : undefined;
  }

  async revoke(adminId: string, keyId: string): Promise<ApiKeyRecord | undefined> {
    const result = await this.pool.query(
      `update auth.api_keys
         set status = 'revoked', revoked_at = coalesce(revoked_at, now()), updated_at = now()
       where id = $1 and admin_id = $2
       returning *`,
      [keyId, adminId],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : undefined;
  }

  async touchUsage(keyId: string, usedAt: string, ip?: string): Promise<void> {
    await this.pool.query(
      `update auth.api_keys
         set last_used_at = $2::timestamptz,
             last_used_ip = coalesce($3, last_used_ip)
       where id = $1`,
      [keyId, usedAt, ip ?? null],
    );
  }

  async removeAccountReference(accountId: string): Promise<void> {
    await this.pool.query(
      `update auth.api_keys
         set account_ids = array_remove(account_ids, $1::uuid),
             updated_at = now()
       where account_ids is not null and $1::uuid = any(account_ids)`,
      [accountId],
    );
  }
}
