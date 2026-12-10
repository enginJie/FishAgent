import { isIP } from 'node:net';
import { ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { credentialFingerprint, decryptCredentialValue, encryptCredentialValue } from './credential-crypto.js';
import { ServiceError } from './services.js';

const ALWAYS_BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'fd00:ec2::254',
]);

function stripBrackets(hostname: string): string {
  return hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase();
}

export function isMetadataHost(hostname: string): boolean {
  const host = stripBrackets(hostname);
  return ALWAYS_BLOCKED_HOSTS.has(host) || host.startsWith('169.254.');
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = stripBrackets(hostname);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
    if (host.startsWith('::ffff:')) return isPrivateOrLoopbackHost(host.slice('::ffff:'.length));
    return false;
  }
  return false;
}

export function maskProxyUrl(parsed: URL): string {
  const hostPart = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  if (parsed.username || parsed.password) {
    return `${parsed.protocol}//***@${hostPart}`;
  }
  return `${parsed.protocol}//${hostPart}`;
}

export function validateAndNormalizeProxyUrl(
  raw: string,
  options: { allowPrivate?: boolean } = {},
): { normalizedUrl: string; maskedUrl: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed.length > 512) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '代理地址不能为空且长度不能超过 512 字符');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServiceError(422, 'VALIDATION_FAILED', '代理地址格式无效，请使用 http://[user:pass@]host:port 或 https://host:port');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ServiceError(422, 'VALIDATION_FAILED', '账号代理仅支持 http:// 或 https:// 协议');
  }
  if (!parsed.hostname) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '代理地址缺少主机名');
  }
  if (isMetadataHost(parsed.hostname)) {
    throw new ServiceError(422, 'VALIDATION_FAILED', '禁止将云元数据地址配置为代理');
  }
  if (!options.allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new ServiceError(
      422,
      'VALIDATION_FAILED',
      '默认禁止内网或回环代理地址（如需使用本机/局域网代理，请在服务端设置 MARKET_PROXY_ALLOW_PRIVATE=true）',
    );
  }
  // Canonicalize without path/query/hash so ProxyAgent uses clean origin + auth
  const clean = new URL(`${parsed.protocol}//${parsed.host}`);
  clean.username = parsed.username;
  clean.password = parsed.password;
  return {
    normalizedUrl: clean.toString().replace(/\/$/, ''),
    maskedUrl: maskProxyUrl(clean),
  };
}

export function encryptAccountProxyUrl(normalizedUrl: string, encryptionKey: string): string {
  return encryptCredentialValue(normalizedUrl, encryptionKey);
}

export function decryptAccountProxyUrl(ciphertext: string, encryptionKey: string): string {
  return decryptCredentialValue(ciphertext, encryptionKey);
}

export type ProxyFetchImpl = (input: string | URL, init?: RequestInit) => Promise<Response>;

/**
 * Manages cached per-account undici ProxyAgent instances so each Xianyu account
 * can optionally route MTOP search/detail/session requests through its own proxy IP
 * without impacting accounts that do not configure a proxy.
 */
export class AccountProxyRuntime {
  private readonly cache = new Map<string, { fingerprint: string; agent: ProxyAgent }>();

  constructor(
    private readonly loadCiphertext: (accountId: string) => Promise<string | undefined>,
    private readonly encryptionKey: string,
    private readonly options: { allowPrivate?: boolean; createAgent?: (proxyUrl: string) => ProxyAgent } = {},
  ) {}

  async resolveFetch(accountId: string): Promise<ProxyFetchImpl | undefined> {
    const ciphertext = await this.loadCiphertext(accountId);
    if (!ciphertext) {
      await this.invalidate(accountId);
      return undefined;
    }
    const rawUrl = decryptAccountProxyUrl(ciphertext, this.encryptionKey);
    const { normalizedUrl } = validateAndNormalizeProxyUrl(rawUrl, { allowPrivate: this.options.allowPrivate });
    const fp = credentialFingerprint(normalizedUrl);
    let entry = this.cache.get(accountId);
    if (!entry || entry.fingerprint !== fp) {
      if (entry) {
        await entry.agent.close().catch(() => undefined);
      }
      const agent = this.options.createAgent ? this.options.createAgent(normalizedUrl) : new ProxyAgent(normalizedUrl);
      entry = { fingerprint: fp, agent };
      this.cache.set(accountId, entry);
    }
    const dispatcher = entry.agent;
    return async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const response = await undiciFetch(input, {
        ...(init as UndiciRequestInit | undefined),
        dispatcher,
      });
      return response as unknown as Response;
    };
  }

  async invalidate(accountId: string): Promise<void> {
    const entry = this.cache.get(accountId);
    if (!entry) return;
    this.cache.delete(accountId);
    await entry.agent.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    const entries = [...this.cache.values()];
    this.cache.clear();
    await Promise.all(entries.map((entry) => entry.agent.close().catch(() => undefined)));
  }
}
