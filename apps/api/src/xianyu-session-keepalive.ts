import {
  XIANYU_TOP_SITE,
  applySetCookies,
  cookieHeaderForUrl,
  cookieHeaderFromSnapshot,
  cookieSnapshotFromMetadata,
  cookieValue as snapshotCookieValue,
  metadataWithCookieSnapshot,
  normalizeCookieSnapshot,
  setCookieValues,
  type XianyuCookieSnapshot,
} from './xianyu-cookie-jar.js';
import { xianyuSecChUa, xianyuSecChUaPlatform, xianyuSessionUserAgent } from './xianyu-browser-identity.js';
import { inspectXianyuVerification } from './xianyu-verification-response.js';
import type { XianyuSilentSessionRenewResult } from './xianyu-verification-browser.js';

export const XIANYU_HAS_LOGIN_URL = 'https://passport.goofish.com/newlogin/hasLogin.do?appName=xianyu&fromSite=77';
export const XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY = 'lastPassportKeepaliveAt';
export const XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY = 'lastImTokenRefreshAt';
export const XIANYU_LAST_SESSION_RENEW_AT_KEY = 'lastSessionRenewAt';
export const XIANYU_LAST_SESSION_RENEW_TIER_KEY = 'lastSessionRenewTier';

export const DEFAULT_PASSPORT_KEEPALIVE_INTERVAL_MS = 3 * 60 * 60_000;
export const DEFAULT_IM_TOKEN_ROTATE_MIN_INTERVAL_MS = 12 * 60 * 60_000;
export const DEFAULT_L1_FAILURE_COOLDOWN_MS = 5 * 60_000;
export const DEFAULT_L2_BROWSER_COOLDOWN_MS = 30 * 60_000;

export type XianyuSessionRenewTier = 'l1_has_login' | 'l2_browser_quick_enter';

export interface XianyuSessionRenewInput {
  adminId: string;
  accountId: string;
  api?: string;
  expectedUserId?: string;
  cookieHeader: string;
  cookieSnapshot?: XianyuCookieSnapshot;
  metadata?: Record<string, string>;
}

export interface XianyuSessionRenewResult {
  renewed: boolean;
  tier?: XianyuSessionRenewTier;
  verificationRequired?: boolean;
  reason?: string;
  cookieHeader?: string;
  cookieSnapshot?: XianyuCookieSnapshot;
  metadata?: Record<string, string>;
}

export interface XianyuSilentBrowserRenewer {
  readonly enabled: boolean;
  attemptSilentSessionRenewal(input: {
    profileKey: string;
    expectedUserId?: string;
    initialCookieSnapshot?: XianyuCookieSnapshot;
    userAgent?: string;
    timeoutMs?: number;
  }): Promise<XianyuSilentSessionRenewResult>;
}

export interface XianyuSessionKeepaliveOptions {
  enabled?: boolean;
  browserRenewEnabled?: boolean;
  timeoutMs?: number;
  l1FailureCooldownMs?: number;
  l2CooldownMs?: number;
  passportKeepaliveIntervalMs?: number;
  resolveExpectedUserId?: (adminId: string, accountId: string) => Promise<string | undefined>;
  resolveFetch?: (adminId: string, accountId: string) => Promise<((input: string | URL, init?: RequestInit) => Promise<Response>) | undefined>;
  verificationBrowser?: XianyuSilentBrowserRenewer;
  now?: () => number;
}

export class XianyuSessionKeepaliveService {
  private readonly enabled: boolean;
  private readonly browserRenewEnabled: boolean;
  private readonly timeoutMs: number;
  private readonly l1FailureCooldownMs: number;
  private readonly l2CooldownMs: number;
  private readonly passportKeepaliveIntervalMs: number;
  private readonly resolveExpectedUserId?: XianyuSessionKeepaliveOptions['resolveExpectedUserId'];
  private readonly resolveFetch?: XianyuSessionKeepaliveOptions['resolveFetch'];
  private readonly verificationBrowser?: XianyuSilentBrowserRenewer;
  private readonly now: () => number;
  private readonly reactiveInFlight = new Map<string, Promise<XianyuSessionRenewResult>>();
  private readonly l1CooldownUntil = new Map<string, number>();
  private readonly l2CooldownUntil = new Map<string, number>();

  constructor(options: XianyuSessionKeepaliveOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.browserRenewEnabled = options.browserRenewEnabled ?? true;
    this.timeoutMs = Math.max(2_000, Math.floor(options.timeoutMs ?? 15_000));
    this.l1FailureCooldownMs = Math.max(0, Math.floor(options.l1FailureCooldownMs ?? DEFAULT_L1_FAILURE_COOLDOWN_MS));
    this.l2CooldownMs = Math.max(0, Math.floor(options.l2CooldownMs ?? DEFAULT_L2_BROWSER_COOLDOWN_MS));
    this.passportKeepaliveIntervalMs = Math.max(0, Math.floor(options.passportKeepaliveIntervalMs ?? DEFAULT_PASSPORT_KEEPALIVE_INTERVAL_MS));
    this.resolveExpectedUserId = options.resolveExpectedUserId;
    this.resolveFetch = options.resolveFetch;
    this.verificationBrowser = options.verificationBrowser;
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Proactively warm `cookie2` / `sgcookie` via passport `hasLogin.do` on a
   * gentle multi-hour cadence during scheduled chat session maintenance.
   */
  async proactivePassportKeepalive(input: XianyuSessionRenewInput): Promise<XianyuSessionRenewResult> {
    if (!this.enabled) return { renewed: false, reason: 'keepalive_disabled' };
    const nowMs = this.now();
    const lastAtRaw = input.metadata?.[XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY];
    const lastAtMs = lastAtRaw ? Date.parse(lastAtRaw) : Number.NaN;
    if (this.passportKeepaliveIntervalMs > 0 && Number.isFinite(lastAtMs) && nowMs - lastAtMs < this.passportKeepaliveIntervalMs) {
      return { renewed: false, reason: 'passport_keepalive_fresh' };
    }
    const key = `${input.adminId}:${input.accountId}`;
    const cooldownUntil = this.l1CooldownUntil.get(key) ?? 0;
    if (nowMs < cooldownUntil) {
      return { renewed: false, reason: 'l1_cooldown_active' };
    }
    const result = await this.renewViaHasLogin(input, 'proactive');
    if (!result.renewed && this.l1FailureCooldownMs > 0 && result.reason !== 'missing_unb') {
      this.l1CooldownUntil.set(key, this.now() + this.l1FailureCooldownMs);
    }
    return result;
  }

  /**
   * Reactive 2-tier recovery invoked when an MTOP request returns
   * `FAIL_SYS_SESSION_EXPIRED` before marking the account expired.
   *
   * - Single-flight per `(adminId, accountId)` so concurrent failures coalesce.
   * - L1: silent HTTP `passport.goofish.com/newlogin/hasLogin.do`.
   * - L2: headless persistent Chrome `/bought` quick-enter fallback (30m cooldown).
   */
  async attemptReactiveRenewal(input: XianyuSessionRenewInput): Promise<XianyuSessionRenewResult> {
    if (!this.enabled) return { renewed: false, reason: 'keepalive_disabled' };
    const key = `${input.adminId}:${input.accountId}`;
    const existing = this.reactiveInFlight.get(key);
    if (existing) return existing;

    const task = this.runReactiveRenewal(key, input).finally(() => {
      if (this.reactiveInFlight.get(key) === task) this.reactiveInFlight.delete(key);
    });
    this.reactiveInFlight.set(key, task);
    return task;
  }

  private async runReactiveRenewal(key: string, input: XianyuSessionRenewInput): Promise<XianyuSessionRenewResult> {
    const nowMs = this.now();
    const expectedUserId = input.expectedUserId ?? await this.resolveExpectedUserId?.(input.adminId, input.accountId).catch(() => undefined);
    const enrichedInput: XianyuSessionRenewInput = { ...input, expectedUserId };

    // Tier L1: lightweight passport hasLogin.do renewal
    const l1Cooldown = this.l1CooldownUntil.get(key) ?? 0;
    let l1Result: XianyuSessionRenewResult;
    if (nowMs < l1Cooldown) {
      l1Result = { renewed: false, tier: 'l1_has_login', reason: 'l1_cooldown_active' };
    } else {
      l1Result = await this.renewViaHasLogin(enrichedInput, 'reactive');
      if (l1Result.renewed) {
        this.l1CooldownUntil.delete(key);
        return l1Result;
      }
      if (this.l1FailureCooldownMs > 0 && l1Result.reason !== 'missing_unb') {
        this.l1CooldownUntil.set(key, this.now() + this.l1FailureCooldownMs);
      }
      if (l1Result.verificationRequired) {
        // Never attempt headless browser quick-enter while a verification challenge is active.
        return l1Result;
      }
    }

    // Tier L2: persistent Chrome profile `/bought` quick-enter recovery
    if (!this.browserRenewEnabled || !this.verificationBrowser?.enabled) {
      return l1Result;
    }
    const l2Cooldown = this.l2CooldownUntil.get(key) ?? 0;
    if (this.now() < l2Cooldown) {
      console.info(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: 'session_renew_l2_cooldown_skipped',
        adminId: input.adminId,
        accountId: input.accountId,
        api: input.api,
      }));
      return { renewed: false, tier: 'l2_browser_quick_enter', reason: 'l2_cooldown_active' };
    }
    // Reserve cooldown before launching Chrome so repeated failures cannot storm browsers.
    if (this.l2CooldownMs > 0) {
      this.l2CooldownUntil.set(key, this.now() + this.l2CooldownMs);
    }

    return this.renewViaBrowserQuickEnter(enrichedInput);
  }

  private async renewViaHasLogin(
    input: XianyuSessionRenewInput,
    mode: 'proactive' | 'reactive',
  ): Promise<XianyuSessionRenewResult> {
    const initialSnapshot = input.cookieSnapshot ?? cookieSnapshotFromMetadata(input.metadata);
    const unb = extractCookieField(input.cookieHeader, initialSnapshot, 'unb', XIANYU_HAS_LOGIN_URL);
    if (!unb) {
      return { renewed: false, tier: 'l1_has_login', reason: 'missing_unb' };
    }
    if (input.expectedUserId && normalizeUserId(unb) !== normalizeUserId(input.expectedUserId)) {
      console.warn(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: 'session_renew_l1_identity_mismatch',
        mode,
        adminId: input.adminId,
        accountId: input.accountId,
      }));
      return { renewed: false, tier: 'l1_has_login', reason: 'identity_mismatch' };
    }

    const cookie2 = extractCookieField(input.cookieHeader, initialSnapshot, 'cookie2', XIANYU_HAS_LOGIN_URL);
    const xsrf = extractCookieField(input.cookieHeader, initialSnapshot, 'XSRF-TOKEN', XIANYU_HAS_LOGIN_URL);
    const cna = extractCookieField(input.cookieHeader, initialSnapshot, 'cna', XIANYU_HAS_LOGIN_URL);
    const sessionUserAgent = xianyuSessionUserAgent(
      input.metadata?.loginMethod === 'password_http' ? input.metadata.loginUserAgent : undefined,
    );
    const requestCookieHeader = initialSnapshot
      ? (cookieHeaderForUrl(initialSnapshot, XIANYU_HAS_LOGIN_URL, this.now(), XIANYU_TOP_SITE) || input.cookieHeader)
      : input.cookieHeader;

    const formBody = new URLSearchParams({
      hid: unb,
      ltl: 'true',
      appName: 'xianyu',
      appEntrance: 'web',
      _csrf_token: xsrf,
      umidToken: '',
      hsiz: cookie2,
      bizParams: 'taobaoBizLoginFrom=web',
      mainPage: 'false',
      isMobile: 'false',
      lang: 'zh_CN',
      returnUrl: '',
      fromSite: '77',
      isIframe: 'true',
      documentReferer: 'https://www.goofish.com/',
      defaultView: 'hasLogin',
      umidTag: 'SERVER',
      deviceId: cna,
    });

    try {
      const fetchFn = (await this.resolveFetch?.(input.adminId, input.accountId)) ?? fetch;
      const response = await fetchFn(XIANYU_HAS_LOGIN_URL, {
        method: 'POST',
        headers: {
          accept: 'application/json, text/plain, */*',
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://passport.goofish.com',
          referer: 'https://passport.goofish.com/',
          'sec-ch-ua': xianyuSecChUa(sessionUserAgent),
          'sec-ch-ua-mobile': '?0',
          'sec-ch-ua-platform': xianyuSecChUaPlatform(sessionUserAgent),
          'user-agent': sessionUserAgent,
          cookie: requestCookieHeader,
        },
        body: formBody.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const setCookies = setCookieValues(response.headers);
      const raw = await response.text();

      let payload: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          payload = parsed as Record<string, unknown>;
        }
      } catch {
        payload = undefined;
      }

      if (inspectXianyuVerification(payload ?? { url: response.url }, raw).required || hasPassportChallenge(payload)) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: mode === 'proactive' ? 'passport_keepalive_verification_required' : 'session_renew_l1_verification_required',
          adminId: input.adminId,
          accountId: input.accountId,
          api: input.api,
        }));
        return {
          renewed: false,
          tier: 'l1_has_login',
          verificationRequired: true,
          reason: 'verification_required',
        };
      }

      const content = record(payload?.content);
      const data = record(content.data);
      const hasError = payload?.hasError === true || content.success === false;
      const loginConfirmed = !hasError && (content.success === true || data.hasLogin === true);
      if (!response.ok || !loginConfirmed) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: mode === 'proactive' ? 'passport_keepalive_failed' : 'session_renew_l1_failed',
          adminId: input.adminId,
          accountId: input.accountId,
          api: input.api,
          status: response.status,
          setCookieCount: setCookies.length,
        }));
        return { renewed: false, tier: 'l1_has_login', reason: 'has_login_rejected' };
      }

      let nextSnapshot = initialSnapshot;
      let nextCookieHeader = input.cookieHeader;
      if (setCookies.length > 0) {
        if (nextSnapshot) {
          nextSnapshot = applySetCookies(nextSnapshot, XIANYU_HAS_LOGIN_URL, setCookies, this.now(), XIANYU_TOP_SITE);
          nextCookieHeader = cookieHeaderFromSnapshot(nextSnapshot) || mergeFlatCookies(input.cookieHeader, setCookies);
        } else {
          nextCookieHeader = mergeFlatCookies(input.cookieHeader, setCookies);
        }
      }

      // Fail-closed cookie2 & cross-account verification after absorbing Set-Cookie
      const resultingCookie2 = extractCookieField(nextCookieHeader, nextSnapshot, 'cookie2', 'https://h5api.m.goofish.com/');
      if (!resultingCookie2) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: mode === 'proactive' ? 'passport_keepalive_cookie2_cleared' : 'session_renew_l1_cookie2_cleared',
          adminId: input.adminId,
          accountId: input.accountId,
        }));
        return { renewed: false, tier: 'l1_has_login', reason: 'cookie2_missing_after_renew' };
      }
      const resultingUnb = extractCookieField(nextCookieHeader, nextSnapshot, 'unb', 'https://h5api.m.goofish.com/');
      if (input.expectedUserId && resultingUnb && normalizeUserId(resultingUnb) !== normalizeUserId(input.expectedUserId)) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: 'session_renew_l1_post_identity_mismatch',
          adminId: input.adminId,
          accountId: input.accountId,
        }));
        return { renewed: false, tier: 'l1_has_login', reason: 'identity_mismatch' };
      }

      // In reactive SESSION_EXPIRED recovery, require actual Set-Cookie update
      // so we don't blindly retry with an identical expired cookie header.
      if (mode === 'reactive' && setCookies.length === 0) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: 'session_renew_l1_no_cookie_update',
          adminId: input.adminId,
          accountId: input.accountId,
          api: input.api,
        }));
        return { renewed: false, tier: 'l1_has_login', reason: 'no_cookie_update' };
      }

      const nowIso = new Date(this.now()).toISOString();
      const baseMeta: Record<string, string> = {
        ...(input.metadata ?? {}),
        [XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY]: nowIso,
        ...(mode === 'reactive'
          ? {
              [XIANYU_LAST_SESSION_RENEW_AT_KEY]: nowIso,
              [XIANYU_LAST_SESSION_RENEW_TIER_KEY]: 'l1_has_login',
            }
          : {}),
      };
      const nextMetadata = nextSnapshot ? metadataWithCookieSnapshot(baseMeta, nextSnapshot) : baseMeta;

      console.info(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: mode === 'proactive' ? 'passport_keepalive_succeeded' : 'session_renew_l1_succeeded',
        adminId: input.adminId,
        accountId: input.accountId,
        api: input.api,
        setCookieCount: setCookies.length,
      }));
      return {
        renewed: true,
        tier: 'l1_has_login',
        cookieHeader: nextCookieHeader,
        cookieSnapshot: nextSnapshot,
        metadata: nextMetadata,
      };
    } catch (error) {
      console.warn(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: mode === 'proactive' ? 'passport_keepalive_error' : 'session_renew_l1_error',
        adminId: input.adminId,
        accountId: input.accountId,
        api: input.api,
        error: error instanceof Error ? error.message : String(error),
      }));
      return { renewed: false, tier: 'l1_has_login', reason: 'has_login_network_error' };
    }
  }

  private async renewViaBrowserQuickEnter(input: XianyuSessionRenewInput): Promise<XianyuSessionRenewResult> {
    if (!this.verificationBrowser?.enabled) {
      return { renewed: false, tier: 'l2_browser_quick_enter', reason: 'browser_disabled' };
    }
    try {
      const initialSnapshot = input.cookieSnapshot ?? cookieSnapshotFromMetadata(input.metadata);
      const userAgent = input.metadata?.loginMethod === 'password_http' ? input.metadata.loginUserAgent : undefined;
      const result = await this.verificationBrowser.attemptSilentSessionRenewal({
        profileKey: input.accountId,
        expectedUserId: input.expectedUserId,
        initialCookieSnapshot: initialSnapshot,
        userAgent,
        timeoutMs: Math.max(20_000, this.timeoutMs),
      });

      if (!result.renewed || !result.cookieSnapshot?.length) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: 'session_renew_l2_browser_failed',
          adminId: input.adminId,
          accountId: input.accountId,
          api: input.api,
          reason: result.reason,
          verificationRequired: Boolean(result.verificationRequired),
        }));
        return {
          renewed: false,
          tier: 'l2_browser_quick_enter',
          verificationRequired: result.verificationRequired,
          reason: result.reason ?? 'browser_renew_failed',
        };
      }

      const normalizedSnapshot = normalizeCookieSnapshot(result.cookieSnapshot);
      const nextCookieHeader = cookieHeaderFromSnapshot(normalizedSnapshot);
      const resultingUnb = extractCookieField(nextCookieHeader, normalizedSnapshot, 'unb', 'https://h5api.m.goofish.com/');
      const resultingCookie2 = extractCookieField(nextCookieHeader, normalizedSnapshot, 'cookie2', 'https://h5api.m.goofish.com/');

      if (!resultingCookie2 || !resultingUnb) {
        return { renewed: false, tier: 'l2_browser_quick_enter', reason: 'browser_cookies_incomplete' };
      }
      if (input.expectedUserId && normalizeUserId(resultingUnb) !== normalizeUserId(input.expectedUserId)) {
        console.warn(JSON.stringify({
          component: 'xianyu-session-keepalive',
          event: 'session_renew_l2_identity_mismatch',
          adminId: input.adminId,
          accountId: input.accountId,
        }));
        return { renewed: false, tier: 'l2_browser_quick_enter', reason: 'SESSION_RENEW_IDENTITY_MISMATCH' };
      }

      const nowIso = new Date(this.now()).toISOString();
      const baseMeta: Record<string, string> = {
        ...(input.metadata ?? {}),
        [XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY]: nowIso,
        [XIANYU_LAST_SESSION_RENEW_AT_KEY]: nowIso,
        [XIANYU_LAST_SESSION_RENEW_TIER_KEY]: 'l2_browser_quick_enter',
      };
      const nextMetadata = normalizedSnapshot ? metadataWithCookieSnapshot(baseMeta, normalizedSnapshot) : baseMeta;

      console.info(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: 'session_renew_l2_browser_succeeded',
        adminId: input.adminId,
        accountId: input.accountId,
        api: input.api,
        clickedQuickEnter: Boolean(result.clickedQuickEnter),
      }));
      return {
        renewed: true,
        tier: 'l2_browser_quick_enter',
        cookieHeader: nextCookieHeader,
        cookieSnapshot: normalizedSnapshot,
        metadata: nextMetadata,
      };
    } catch (error) {
      console.warn(JSON.stringify({
        component: 'xianyu-session-keepalive',
        event: 'session_renew_l2_browser_error',
        adminId: input.adminId,
        accountId: input.accountId,
        api: input.api,
        error: error instanceof Error ? error.message : String(error),
      }));
      return { renewed: false, tier: 'l2_browser_quick_enter', reason: 'browser_renew_error' };
    }
  }
}

function extractCookieField(
  cookieHeader: string,
  snapshot: XianyuCookieSnapshot | undefined,
  name: string,
  url: string,
): string {
  const fromSnapshot = snapshotCookieValue(snapshot, name, url, XIANYU_TOP_SITE);
  if (fromSnapshot) return fromSnapshot;
  const target = name.toLowerCase();
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim().toLowerCase() === target) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

function mergeFlatCookies(cookieHeader: string, setCookies: string[]): string {
  const values = new Map<string, string>();
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index > 0) values.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  for (const raw of setCookies) {
    const first = raw.split(';', 1)[0] ?? '';
    const index = first.indexOf('=');
    if (index > 0) {
      const k = first.slice(0, index).trim();
      const v = first.slice(index + 1).trim();
      if (v) values.set(k, v);
    }
  }
  return [...values.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function hasPassportChallenge(payload: Record<string, unknown> | undefined): boolean {
  if (!payload) return false;
  const content = record(payload.content);
  const data = record(content.data);
  const candidates = [
    data.iframeRedirectUrl,
    data.redirectUrl,
    data.h5Url,
    data.url,
    data.resultCode,
    content.message,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
  return /punish|captcha|verify|slider|baxia|rgv587|_____tmd_____/i.test(candidates);
}

function normalizeUserId(value: string): string {
  return value.trim().replace(/^0+/, '') || value.trim();
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
