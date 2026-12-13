import type { AccountRecord, CredentialRecord } from './domain.js';
import { ServiceError } from './services.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';
import {
  DEFAULT_PASSPORT_KEEPALIVE_INTERVAL_MS,
  XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY,
  XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY,
} from './xianyu-session-keepalive.js';

export interface XianyuChatRefreshOptions {
  now?: number;
  /** Minimum interval between proactive `pc.login.token` rotations; 0 disables throttling. */
  tokenRotateMinIntervalMs?: number;
  /** Optional proactive `passport.goofish.com/newlogin/hasLogin.do` keepalive hook. */
  passportKeepalive?: (input: {
    adminId: string;
    account: AccountRecord;
    cookieHeader: string;
    metadata?: Record<string, string>;
  }) => Promise<{ renewed: boolean; cookieHeader?: string; metadata?: Record<string, string> }>;
  /** Minimum interval between proactive `hasLogin.do` keepalive calls. */
  passportKeepaliveIntervalMs?: number;
}

export interface XianyuChatRefreshResult {
  cookieHeader: string;
  accessToken: string;
  deviceId: string;
  metadata: Record<string, string>;
  tokenRotated: boolean;
  passportRenewed: boolean;
}

/**
 * Refresh an active chat session through buffered HTTP MTOP calls.
 *
 * - Always runs lightweight `loginuser.get` (`verifyLogin`) to keep `_m_h5_tk`
 *   fresh and verify account identity.
 * - Optionally runs proactive `hasLogin.do` every few hours to keep `cookie2` /
 *   `sgcookie` alive before the 24h Web session TTL expires.
 * - Throttles heavy `pc.login.token` rotation when `tokenRotateMinIntervalMs > 0`
 *   and an active IM accessToken was already rotated recently.
 */
export async function refreshXianyuChatRequests(
  mtop: XianyuMtopClient,
  adminId: string,
  account: AccountRecord,
  credential: CredentialRecord,
  options: XianyuChatRefreshOptions = {},
): Promise<XianyuChatRefreshResult> {
  const now = options.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const deviceId = credential.deviceId ?? `xianyu-${account.id}`;
  const session = mtop.createCredentialSession(adminId, account.id, { ...credential, deviceId });
  const verify = await session.client.verifyLogin(adminId, account.id);
  const expectedUserId = expectedXianyuUserId(account, credential);
  const verifiedUserId = loginUserId(verify.response);
  if (!verify.success) {
    throw new ServiceError(verify.accountInvalid ? 401 : 502, verify.errorCode ?? 'XIANYU_CHAT_REFRESH_FAILED', verify.message ?? 'unable to verify xianyu session');
  }
  if (expectedUserId && verifiedUserId !== expectedUserId) {
    throw new ServiceError(409, 'XIANYU_CHAT_IDENTITY_MISMATCH', '闲鱼会话身份与当前账号不一致');
  }

  let current = session.getCredential();
  let cookieHeader = current.cookieHeader ?? verify.cookieHeader ?? credential.cookieHeader ?? '';
  let metadata: Record<string, string> = { ...(current.metadata ?? credential.metadata) };
  let passportRenewed = false;

  // Proactive passport hasLogin.do keepalive on a gentle multi-hour cadence
  if (options.passportKeepalive) {
    const keepaliveIntervalMs = Math.max(0, Math.floor(options.passportKeepaliveIntervalMs ?? DEFAULT_PASSPORT_KEEPALIVE_INTERVAL_MS));
    const lastPassportAnchor = metadata[XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY] || credential.createdAt;
    const lastPassportMs = lastPassportAnchor ? Date.parse(lastPassportAnchor) : Number.NaN;
    const keepaliveDue = !Number.isFinite(lastPassportMs) || (now - lastPassportMs) >= keepaliveIntervalMs;
    if (keepaliveDue) {
      try {
        const renewed = await options.passportKeepalive({
          adminId,
          account,
          cookieHeader,
          metadata,
        });
        if (renewed.renewed) {
          passportRenewed = true;
          if (renewed.cookieHeader) cookieHeader = renewed.cookieHeader;
          if (renewed.metadata) metadata = { ...metadata, ...renewed.metadata };
          metadata[XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY] = metadata[XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY] || nowIso;
        }
      } catch {
        // Never tear down a healthy IM listener over a transient passport keepalive blip.
      }
    }
  }

  // Decide whether heavy `pc.login.token` rotation is actually due
  const tokenRotateMinIntervalMs = Math.max(0, Math.floor(options.tokenRotateMinIntervalMs ?? 0));
  const lastTokenRefreshRaw = metadata[XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY];
  const lastTokenRefreshMs = lastTokenRefreshRaw ? Date.parse(lastTokenRefreshRaw) : Number.NaN;
  const existingAccessToken = credential.accessToken?.trim();
  const shouldRotateToken = !existingAccessToken
    || tokenRotateMinIntervalMs <= 0
    || !Number.isFinite(lastTokenRefreshMs)
    || (now - lastTokenRefreshMs) >= tokenRotateMinIntervalMs;

  if (!shouldRotateToken && existingAccessToken) {
    console.info(JSON.stringify({
      component: 'xianyu-session-keepalive',
      event: 'im_token_rotate_skipped_fresh',
      adminId,
      accountId: account.id,
      passportRenewed,
    }));
    return {
      cookieHeader,
      accessToken: existingAccessToken,
      deviceId,
      metadata,
      tokenRotated: false,
      passportRenewed,
    };
  }

  // If passport keepalive updated cookies, seed a fresh buffered session so
  // `fetchImToken` sends the renewed cookie2/sgcookie and preserves deltas.
  const tokenSession = passportRenewed
    ? mtop.createCredentialSession(adminId, account.id, { ...credential, deviceId, cookieHeader, metadata })
    : session;
  const token = await tokenSession.client.fetchImToken(adminId, account.id, deviceId, { referer: 'https://www.goofish.com/im' });
  if (!token.success || !token.accessToken) {
    throw new ServiceError(token.accountInvalid ? 401 : 502, token.errorCode ?? 'IM_TOKEN_MISSING', token.message ?? 'unable to refresh xianyu im token');
  }
  current = tokenSession.getCredential();
  const finalMetadata: Record<string, string> = {
    ...metadata,
    ...(current.metadata ?? {}),
    [XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY]: nowIso,
  };
  return {
    cookieHeader: current.cookieHeader ?? token.cookieHeader ?? cookieHeader,
    accessToken: token.accessToken,
    deviceId,
    metadata: finalMetadata,
    tokenRotated: true,
    passportRenewed,
  };
}

function expectedXianyuUserId(account: AccountRecord, credential: CredentialRecord): string | undefined {
  return account.platformUserId?.trim() || account.sellerRef?.trim() || cookieHeaderValue(credential.cookieHeader, 'unb') || undefined;
}

function cookieHeaderValue(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  const target = name.toLowerCase();
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim().toLowerCase() === target) {
      const value = part.slice(idx + 1).trim();
      return value || undefined;
    }
  }
  return undefined;
}

function loginUserId(response: Record<string, unknown> | undefined): string | undefined {
  const data = response && typeof response.data === 'object' && response.data && !Array.isArray(response.data)
    ? response.data as Record<string, unknown>
    : undefined;
  const value = data?.userId;
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() || undefined : undefined;
}
