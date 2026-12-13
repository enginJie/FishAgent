import type { VerificationRuntime } from './verification-runtime.js';
import type { VerificationSubject } from './verification-domain.js';
import { mkdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { XIANYU_TOP_SITE, cookieValue as snapshotCookieValue, normalizeCookieSnapshot, type XianyuCookieSnapshot } from './xianyu-cookie-jar.js';
import { inspectXianyuVerification } from './xianyu-verification-response.js';
import { createPatchrightVerificationBrowserFactory } from './patchright-verification-browser.js';
import { XIANYU_USER_AGENT, xianyuSessionUserAgent } from './xianyu-browser-identity.js';
import type { XianyuVerificationBrowserFactory, XianyuVerificationContext, XianyuVerificationCookie, XianyuVerificationPage } from './xianyu-browser-port.js';
import { acquireXianyuVerificationProfileLock } from './xianyu-verification-profile-lock.js';
import { XianyuSliderSolver, type XianyuSliderMode } from './xianyu-slider-solver.js';
import { fetchXianyuBrowserImToken, type XianyuBrowserImToken, type XianyuBrowserImTokenRequest } from './xianyu-browser-im-token.js';
import { observeXianyuSliderVerdicts } from './xianyu-slider-verdict.js';
import { verifyXianyuBrowserRead } from './xianyu-browser-mtop.js';
import { browserStageError } from './xianyu-browser-challenge-handoff.js';
import type { XianyuReadRequest } from './xianyu-verification-request.js';
import { presentNativeXianyuChallengeFrame } from './xianyu-native-challenge-frame.js';
import { isNativeXianyuMtopChallenge } from './xianyu-challenge-presentation.js';
import { nativeVerificationCandidate } from './verification-native-candidate.js';

export type XianyuVerificationBrowserMode = 'disabled' | 'launch';

export interface XianyuVerificationBrowserOptions {
  verificationRuntime?: VerificationRuntime;
  mode?: XianyuVerificationBrowserMode;
  sliderMode?: XianyuSliderMode;
  sliderMaxRetries?: number;
  headless?: boolean;
  executablePath?: string;
  userDataDir?: string;
  maxWaitMs?: number;
  pollIntervalMs?: number;
  allowManualFallback?: boolean;
  userAgent?: string;
  /** Injectable boundary for unit tests and future browser implementations. */
  browserFactory?: XianyuVerificationBrowserFactory;
}

export interface XianyuVerificationBrowserResult {
  verificationSessionId?: string;
  finalUrl: string;
  cookieSnapshot: XianyuCookieSnapshot;
  imToken?: XianyuBrowserImToken;
  verifiedRead?: { api: string; userId: string };
}

export interface XianyuSilentSessionRenewResult {
  renewed: boolean;
  finalUrl?: string;
  cookieSnapshot?: XianyuCookieSnapshot;
  clickedQuickEnter?: boolean;
  verificationRequired?: boolean;
  reason?: string;
}

const DEFAULT_MAX_WAIT_MS = 3 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 1_000;

/**
 * A persistent Chrome profile is a singleton resource. Keep this state at
 * module scope so separate service instances in the same API process cannot
 * launch two contexts against one profile and create duplicate tabs.
 */
const activeVerifications = new Map<string, Promise<XianyuVerificationBrowserResult>>();
const profileVerificationTails = new Map<string, Promise<void>>();

/**
 * Keep implicit Chrome profiles outside the repository. Production and
 * container deployments should pass an explicit persistent directory when
 * they need profile reuse; local development must not pollute the workspace.
 */
export function resolveDefaultVerificationUserDataDir(): string {
  return join(tmpdir(), 'xianyu-agent', 'browser_data', 'xianyu-verification');
}

/**
 * Patchright-only verification browser.
 *
 * A persistent system Chrome profile is used per account/session. There is
 * intentionally no CDP fallback: the old CDP path caused blank-window races
 * and made slider input look automated to the platform.
 */
export class XianyuVerificationBrowser {
  private readonly mode: XianyuVerificationBrowserMode;
  private readonly sliderMode: XianyuSliderMode;
  private readonly sliderMaxRetries: number;
  private readonly headless: boolean;
  private readonly executablePath?: string;
  private readonly configuredUserDataDir?: string;
  private readonly maxWaitMs: number;
  private readonly pollIntervalMs: number;
  private readonly allowManualFallback: boolean;
  private readonly userAgent?: string;
  private readonly verificationRuntime?: VerificationRuntime;
  private readonly browserFactory: XianyuVerificationBrowserFactory;

  constructor(options: XianyuVerificationBrowserOptions = {}) {
    this.verificationRuntime = options.verificationRuntime;
    this.mode = options.mode ?? 'disabled';
    this.sliderMode = options.sliderMode ?? 'disabled';
    this.sliderMaxRetries = Math.max(1, Math.floor(options.sliderMaxRetries ?? 3));
    this.headless = options.headless ?? false;
    this.executablePath = options.executablePath;
    this.configuredUserDataDir = options.userDataDir;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.allowManualFallback = options.allowManualFallback ?? false;
    this.userAgent = options.userAgent?.trim() || process.env.XIANYU_BROWSER_USER_AGENT?.trim()
      || (this.sliderMode === 'auto' ? undefined : XIANYU_USER_AGENT);
    this.browserFactory = options.browserFactory ?? createPatchrightVerificationBrowserFactory();
  }

  get enabled(): boolean { return this.mode !== 'disabled'; }
  remoteEnabled(subject: VerificationSubject) { return this.verificationRuntime?.eligible(subject) ?? false; }
  async cancelSubject(id: string) { await this.verificationRuntime?.cancel(id); }
  async failSession(id: string, code: string) { await this.verificationRuntime?.coordinator.failById(id, code); }

  async deleteProfile(profileKey: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(profileKey)) throw new Error('ACCOUNT_PROFILE_KEY_INVALID');
    const directory = join(this.configuredUserDataDir ?? resolveDefaultVerificationUserDataDir(), sanitizeProfileKey(profileKey));
    const key = normalizeProfileLockKey(directory);
    await profileVerificationTails.get(key);
    try { await stat(directory); } catch (error) { if ((error as { code?: string }).code === 'ENOENT') return; throw error; }
    const release = await acquireXianyuVerificationProfileLock(directory, this.maxWaitMs);
    try { await rm(directory, { recursive: true, force: true }); } finally { await release(); }
  }

  async waitForCompletion(input: {
    verificationUrl: string;
    verificationSubject?: VerificationSubject;
    onVerificationSession?: (id: string) => void;
    profileKey?: string;
    initialCookieSnapshot?: XianyuCookieSnapshot;
    allowManualFallback?: boolean;
    maxWaitMs?: number;
    pollIntervalMs?: number;
    imTokenRequest?: XianyuBrowserImTokenRequest;
    readRequest?: { request: XianyuReadRequest; expectedUserId: string };
    /** Server-owned session identity, retained across HTTP and official verification. */
    userAgent?: string;
  }): Promise<XianyuVerificationBrowserResult> {
    if (this.mode === 'disabled') throw new Error('XIANYU_VERIFICATION_BROWSER_DISABLED');
    assertVerificationUrl(input.verificationUrl);
    const profileDir = await this.resolveProfileDir(input.profileKey);
    const profileLockKey = normalizeProfileLockKey(profileDir);
    const verificationKey = `${JSON.stringify(input.verificationSubject ?? null)}\u0000${profileLockKey}\u0000${input.verificationUrl}\u0000${JSON.stringify(input.initialCookieSnapshot ?? [])}\u0000${JSON.stringify(input.imTokenRequest ?? null)}\u0000${JSON.stringify(input.readRequest ?? null)}\u0000${JSON.stringify(input.userAgent ?? null)}`;
    const active = activeVerifications.get(verificationKey);
    if (active) return active;

    const previous = profileVerificationTails.get(profileLockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    profileVerificationTails.set(profileLockKey, tail);

    const task = (async () => {
      await previous;
      try {
        return await this.runVerification(input, profileDir);
      } finally {
        release();
        if (profileVerificationTails.get(profileLockKey) === tail) profileVerificationTails.delete(profileLockKey);
      }
    })();
    activeVerifications.set(verificationKey, task);
    try {
      return await task;
    } finally {
      if (activeVerifications.get(verificationKey) === task) activeVerifications.delete(verificationKey);
    }
  }

  private async runVerification(input: {
    verificationUrl: string;
    verificationSubject?: VerificationSubject;
    onVerificationSession?: (id: string) => void;
    profileKey?: string;
    initialCookieSnapshot?: XianyuCookieSnapshot;
    allowManualFallback?: boolean;
    maxWaitMs?: number;
    pollIntervalMs?: number;
    imTokenRequest?: XianyuBrowserImTokenRequest;
    readRequest?: { request: XianyuReadRequest; expectedUserId: string };
    userAgent?: string;
  }, profileDir: string): Promise<XianyuVerificationBrowserResult> {
    const maxWaitMs = Math.max(250, Math.floor(input.maxWaitMs ?? this.maxWaitMs));
    const pollIntervalMs = Math.max(25, Math.floor(input.pollIntervalMs ?? this.pollIntervalMs));
    const allowManualFallback = input.allowManualFallback ?? this.allowManualFallback;
    const useHeadless = shouldUseHeadlessVerificationBrowser(this.sliderMode, this.headless);
    const hideWindow = shouldHideVerificationWindow(this.sliderMode, useHeadless, allowManualFallback);
    const releaseProfileLock = await acquireXianyuVerificationProfileLock(profileDir, maxWaitMs);
    try {
      const context = await this.browserFactory.launchPersistentContext({
        profileDir,
        headless: useHeadless,
        hideWindow,
        executablePath: this.executablePath,
        userAgent: input.userAgent===undefined ? this.userAgent : xianyuSessionUserAgent(input.userAgent),
        ...(this.sliderMode === 'auto' ? { sliderStrategy: 'ydisks' as const } : {}),
      });
      try {
        await context.addInitScript({ content: buildAutomationEvasionScript() });
        const page = await this.reuseVerificationPage(context);
        const initialSnapshot = normalizeCookieSnapshot(input.initialCookieSnapshot) ?? [];
        if (initialSnapshot.length > 0) {
          try { await context.addCookies(toBrowserCookies(initialSnapshot, input.verificationUrl)); }
          catch (error) { throw browserStageError('XIANYU_VERIFICATION', 'INITIAL_COOKIES', error); }
        }
        let verificationSessionId: string | undefined;
        const verdicts = observeXianyuSliderVerdicts(page);
        const solveChallenge = async (verificationUrl: string): Promise<void> => {
          assertVerificationUrl(verificationUrl);
          const priorSnapshot = mapCookies(await context.cookies());
          const useNativeFrontend = input.verificationSubject && this.verificationRuntime?.eligible(input.verificationSubject)
            && this.verificationRuntime.config.xianyuVerificationNativeEnabled === true && isNativeXianyuMtopChallenge(verificationUrl);
          try {
            const embedded = !useNativeFrontend && input.verificationSubject && this.verificationRuntime?.eligible(input.verificationSubject)
              && await presentNativeXianyuChallengeFrame(page, verificationUrl, maxWaitMs);
            if (!useNativeFrontend && !embedded) await page.goto(verificationUrl, { waitUntil: 'domcontentloaded', timeout: maxWaitMs });
          }
          catch (error) { throw browserStageError('XIANYU_VERIFICATION', 'CHALLENGE_NAVIGATION', error); }
          await waitForPageContent(page, Math.min(maxWaitMs, 12_000), pollIntervalMs);
          await sleep(750);

          if (input.verificationSubject && this.verificationRuntime?.eligible(input.verificationSubject)) {
            verificationSessionId = await this.verificationRuntime.runChallenge({
              subject: input.verificationSubject, page, previousId: verificationSessionId,
              onCreated: id => { verificationSessionId = id; input.onVerificationSession?.(id); },
              closeContext: () => context.close(), verdict: verdicts.read, verdictSequence: verdicts.watermark, pendingAnswers: verdicts.pendingAnswers,
              autoAllowed: this.sliderMode === 'auto',
              ...(useNativeFrontend ? { native: { url: verificationUrl, applyCandidate: async (value: unknown) => {
                const candidate = nativeVerificationCandidate(value, verificationUrl, Date.now());
                // Only the issued host's one candidate Cookie enters this
                // original context. Existing session cookies remain intact.
                await context.addCookies([{ name: 'x5sec', value: candidate.value, domain: candidate.host, path: '/',
                  expires: Math.floor(candidate.expire / 1000), secure: true, httpOnly: false, sameSite: 'None' }]);
              } } } : {}),
              autoAttempt: async (admit, beforeAttempt) => {
                if (this.sliderMode !== 'auto') throw new Error('VERIFICATION_AUTO_DISABLED');
                if (useNativeFrontend) {
                  await admit();
                  const embedded = await presentNativeXianyuChallengeFrame(page, verificationUrl, maxWaitMs);
                  if (!embedded) throw new Error('VERIFICATION_NATIVE_AUTO_UNAVAILABLE');
                  await waitForPageContent(page, Math.min(maxWaitMs, 12_000), pollIntervalMs);
                  await sleep(750);
                }
                return new XianyuSliderSolver(page, { maxRetries: this.sliderMaxRetries,
                  logger: console, readVerdict: verdicts.read, admit, beforeAttempt }).solve();
              },
            });
            return;
          }

          if (this.sliderMode === 'auto') {
            const sliderResult = await new XianyuSliderSolver(page, {
              maxRetries: this.sliderMaxRetries,
              logger: console,
              readVerdict: verdicts.read,
            }).solve();
            if (!sliderResult.success) {
              const reason = sliderResult.failureReason ?? 'unknown';
              console.warn(JSON.stringify({ component: 'xianyu-verification', event: 'slider_auto_solve_failed', strategy: 'ydisks', reason, attempts: sliderResult.attempts, distance: sliderResult.distance, trajectoryPoints: sliderResult.trajectoryPoints, protocolCodes: sliderResult.protocolCodes }));
              if (!allowManualFallback) throw new Error(`XIANYU_VERIFICATION_AUTO_SOLVE_FAILED:${reason}`);
              console.warn(JSON.stringify({ component: 'xianyu-verification', event: 'slider_manual_fallback_wait', reason }));
            } else {
              console.info(JSON.stringify({ component: 'xianyu-verification', event: 'slider_auto_solve_succeeded', strategy: 'ydisks', attempts: sliderResult.attempts, distance: sliderResult.distance, trajectoryPoints: sliderResult.trajectoryPoints, protocolCodes: sliderResult.protocolCodes }));
              // The native transport waits for page session callbacks before
              // re-requesting the API and verifying identity. A challenge may
              // keep its URL or reuse x5sec even after code=0; neither should
              // block that authoritative business check for another 3 minutes.
              if (input.imTokenRequest || input.readRequest) return;
            }
          }

          const deadline = Date.now() + maxWaitMs;
          let lastUrl = page.url();
          let lastCookies = await context.cookies();
          while (Date.now() < deadline) {
            lastUrl = page.url();
            lastCookies = await context.cookies();
            if (isVerificationPageComplete(lastUrl, lastCookies, priorSnapshot)) {
              await sleep(1_000);
              lastCookies = await context.cookies();
              if (isVerificationPageComplete(lastUrl, lastCookies, priorSnapshot)) return;
            }
            if (isBlankOrInvalidVerificationPage(lastUrl)) throw new Error('XIANYU_VERIFICATION_PAGE_EMPTY');
            await sleep(pollIntervalMs);
          }
          console.warn(JSON.stringify({ component: 'xianyu-verification', event: 'verification_completion_timeout',
            nativeTokenRequested: Boolean(input.imTokenRequest), postVerificationUrl: isPostVerificationUrl(lastUrl),
            verificationCookiePresent: lastCookies.some(c => c.name.toLowerCase() === 'x5sec' && Boolean(c.value)),
            platformCode: verdicts.read()?.code }));
          throw new Error('XIANYU_VERIFICATION_TIMEOUT');
        };
        try {
          // The challenge must be issued by this browser's own Token request.
          // A server HTTP challenge belongs to a different network session.
          const imToken = input.imTokenRequest
            ? await fetchXianyuBrowserImToken(context, page, input.imTokenRequest, solveChallenge)
            : undefined;
          const verifiedRead = input.readRequest
            ? await verifyXianyuBrowserRead(context, page, input.readRequest.request, input.readRequest.expectedUserId, solveChallenge)
            : undefined;
          if (!input.imTokenRequest && !input.readRequest) await solveChallenge(input.verificationUrl);
          if (verificationSessionId) await this.verificationRuntime?.coordinator.rechecking(verificationSessionId);
          return { verificationSessionId, finalUrl: page.url(), cookieSnapshot: mapCookies(await context.cookies()),
            ...(imToken ? { imToken } : {}), ...(verifiedRead ? { verifiedRead } : {}) };
        } catch (error) {
          if (verificationSessionId) await this.verificationRuntime?.coordinator.failById(verificationSessionId, 'VERIFICATION_BUSINESS_RECHECK_FAILED').catch(() => undefined);
          throw error;
        } finally { await verdicts.close(); }
      } finally {
        await closeVerificationPages(context);
        await context.close().catch(() => undefined);
      }
    } finally {
      await releaseProfileLock();
    }
  }

  /**
   * L2 headless session renewal using the account's persistent Chrome profile.
   * Navigates to Goofish `/bought` (a strong-auth page that triggers cookie2 /
   * sgcookie / _tb_token_ issuance) and clicks the "快速进入" quick-enter
   * button inside `#alibaba-login-box` if remembered by the browser profile.
   *
   * Never solves sliders or enters retry loops — if a challenge appears, it
   * aborts immediately so verification handling stays strictly controlled.
   */
  async attemptSilentSessionRenewal(input: {
    profileKey: string;
    expectedUserId?: string;
    initialCookieSnapshot?: XianyuCookieSnapshot;
    userAgent?: string;
    timeoutMs?: number;
  }): Promise<XianyuSilentSessionRenewResult> {
    if (this.mode === 'disabled') {
      return { renewed: false, reason: 'browser_disabled' };
    }
    const timeoutMs = Math.max(5_000, Math.min(60_000, Math.floor(input.timeoutMs ?? 25_000)));
    const profileDir = await this.resolveProfileDir(input.profileKey);
    const profileLockKey = normalizeProfileLockKey(profileDir);

    const previous = profileVerificationTails.get(profileLockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => current);
    profileVerificationTails.set(profileLockKey, tail);

    try {
      await previous;
      return await this.runSilentSessionRenewal(input, profileDir, timeoutMs);
    } finally {
      release();
      if (profileVerificationTails.get(profileLockKey) === tail) profileVerificationTails.delete(profileLockKey);
    }
  }

  private async runSilentSessionRenewal(
    input: {
      profileKey: string;
      expectedUserId?: string;
      initialCookieSnapshot?: XianyuCookieSnapshot;
      userAgent?: string;
    },
    profileDir: string,
    timeoutMs: number,
  ): Promise<XianyuSilentSessionRenewResult> {
    const releaseProfileLock = await acquireXianyuVerificationProfileLock(profileDir, timeoutMs);
    try {
      const context = await this.browserFactory.launchPersistentContext({
        profileDir,
        headless: true,
        hideWindow: true,
        executablePath: this.executablePath,
        userAgent: input.userAgent === undefined ? this.userAgent : xianyuSessionUserAgent(input.userAgent),
      });
      try {
        await context.addInitScript({ content: buildAutomationEvasionScript() });
        const page = await this.reuseVerificationPage(context);
        const initialSnapshot = normalizeCookieSnapshot(input.initialCookieSnapshot) ?? [];
        const initialCookie2 = snapshotCookieValue(initialSnapshot, 'cookie2', 'https://h5api.m.goofish.com/', XIANYU_TOP_SITE);
        if (initialSnapshot.length > 0) {
          await context.addCookies(toBrowserCookies(initialSnapshot, 'https://www.goofish.com/')).catch(() => undefined);
        }

        const boughtUrl = 'https://www.goofish.com/bought';
        await page.goto(boughtUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 15_000) });
        await sleep(1_500);

        const initialCheck = await inspectSilentRenewalPage(page);
        if (initialCheck.verificationRequired) {
          return { renewed: false, finalUrl: initialCheck.url, verificationRequired: true, reason: 'browser_verification_required' };
        }

        let clickedQuickEnter = false;
        clickedQuickEnter = await clickQuickEnterButton(page);
        if (clickedQuickEnter) {
          await sleep(3_000);
          const afterClick = await inspectSilentRenewalPage(page);
          if (afterClick.verificationRequired) {
            return {
              renewed: false,
              finalUrl: afterClick.url,
              clickedQuickEnter: true,
              verificationRequired: true,
              reason: 'browser_verification_required_after_click',
            };
          }
        }

        let snapshot = mapCookies(await context.cookies());
        const hasMtopToken = Boolean(snapshotCookieValue(snapshot, '_m_h5_tk', 'https://h5api.m.goofish.com/', XIANYU_TOP_SITE));
        const hasCookie2 = Boolean(snapshotCookieValue(snapshot, 'cookie2', 'https://h5api.m.goofish.com/', XIANYU_TOP_SITE));
        if (hasCookie2 && !hasMtopToken) {
          await page.goto('https://www.goofish.com/im', { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 12_000) }).catch(() => undefined);
          await sleep(1_500);
          const imCheck = await inspectSilentRenewalPage(page);
          if (imCheck.verificationRequired) {
            return { renewed: false, finalUrl: imCheck.url, clickedQuickEnter, verificationRequired: true, reason: 'browser_verification_required' };
          }
          snapshot = mapCookies(await context.cookies());
        }

        const finalCheck = await inspectSilentRenewalPage(page);
        if (finalCheck.verificationRequired) {
          return { renewed: false, finalUrl: finalCheck.url, clickedQuickEnter, verificationRequired: true, reason: 'browser_verification_required' };
        }
        const finalUrl = finalCheck.url;
        const unb = snapshotCookieValue(snapshot, 'unb', 'https://h5api.m.goofish.com/', XIANYU_TOP_SITE);
        const cookie2 = snapshotCookieValue(snapshot, 'cookie2', 'https://h5api.m.goofish.com/', XIANYU_TOP_SITE);
        if (!cookie2 || !unb) {
          return { renewed: false, finalUrl, clickedQuickEnter, reason: 'browser_session_not_authenticated' };
        }
        if (input.expectedUserId && unb.replace(/^0+/, '') !== input.expectedUserId.trim().replace(/^0+/, '')) {
          return { renewed: false, finalUrl, clickedQuickEnter, reason: 'SESSION_RENEW_IDENTITY_MISMATCH' };
        }
        const cookie2Changed = !initialCookie2 || cookie2 !== initialCookie2;
        if (finalCheck.loginRequired || !cookie2Changed) {
          return {
            renewed: false,
            finalUrl,
            clickedQuickEnter,
            reason: finalCheck.loginRequired ? 'browser_login_wall_remaining' : 'browser_cookie2_unchanged',
          };
        }
        return {
          renewed: true,
          finalUrl,
          cookieSnapshot: snapshot,
          clickedQuickEnter,
        };
      } finally {
        await closeVerificationPages(context);
        await context.close().catch(() => undefined);
      }
    } finally {
      await releaseProfileLock();
    }
  }

  private async resolveProfileDir(profileKey = 'default'): Promise<string> {
    const root = resolve(this.configuredUserDataDir ?? resolveDefaultVerificationUserDataDir());
    const safeKey = sanitizeProfileKey(profileKey);
    const profileDir = join(root, safeKey);
    await mkdir(profileDir, { recursive: true });
    return profileDir;
  }

  private async reuseVerificationPage(context: XianyuVerificationContext): Promise<XianyuVerificationPage> {
    const pages = context.pages();
    const page = pages[0] ?? await context.newPage();
    for (const extra of pages.slice(1)) await extra.close().catch(() => undefined);
    return page;
  }
}

async function closeVerificationPages(context: XianyuVerificationContext): Promise<void> {
  let pages: readonly XianyuVerificationPage[] = [];
  try {
    pages = context.pages();
  } catch {
    return;
  }
  for (const page of pages) await page.close().catch(() => undefined);
}

export function shouldUseHeadlessVerificationBrowser(sliderMode: XianyuSliderMode, configuredHeadless: boolean): boolean {
  if (configuredHeadless) return true;
  return sliderMode === 'auto' && process.env.XIANYU_VERIFICATION_AUTO_HEADLESS === 'true';
}

export function shouldHideVerificationWindow(sliderMode: XianyuSliderMode, useHeadless: boolean, allowManualFallback = false): boolean {
  return sliderMode === 'auto' && !useHeadless && !allowManualFallback;
}

export function resolveVerificationCookieUrl(verificationUrl: string): string {
  const url = new URL(verificationUrl);
  url.hash = '';
  url.search = '';
  if (!url.pathname) url.pathname = '/';
  return url.toString();
}

export function isVerificationPageComplete(finalUrl: string, cookies: XianyuCookieSnapshot, initialCookies: XianyuCookieSnapshot = []): boolean {
  if (!isPostVerificationUrl(finalUrl)) return false;
  const current = cookies.find((cookie) => cookie.name.toLowerCase() === 'x5sec' && cookie.value.trim());
  if (!current) return false;
  const initial = initialCookies.find((cookie) => cookie.name.toLowerCase() === 'x5sec');
  return !initial || initial.value !== current.value;
}

function isPostVerificationUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return !/captcha|punish|verify|security/i.test(`${url.pathname}${url.search}${url.hash}`);
  } catch {
    return false;
  }
}

function isBlankOrInvalidVerificationPage(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol !== 'http:' && url.protocol !== 'https:';
  } catch {
    return true;
  }
}

async function waitForPageContent(page: XianyuVerificationPage, maxWaitMs: number, pollIntervalMs: number): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => {
      const body = document.body;
      const html = document.documentElement;
      const text = body?.innerText?.trim() ?? '';
      const renderedNode = body?.querySelector('iframe,canvas,svg,img,video,object,embed,main,section,form,[class],[id],[role]');
      const meaningfulMarkup = (body?.innerHTML?.trim().length ?? 0) > 48 || (html?.outerHTML?.length ?? 0) > 220;
      return { ready: document.readyState !== 'loading', blank: !body || (!text && !renderedNode && !meaningfulMarkup) };
    }).catch(() => ({ ready: false, blank: true }));
    if (state.ready && !state.blank) return;
    await sleep(pollIntervalMs);
  }
  throw new Error('XIANYU_VERIFICATION_PAGE_EMPTY');
}

function toBrowserCookies(snapshot: XianyuCookieSnapshot, verificationUrl: string): XianyuVerificationCookie[] {
  const cookieUrl = resolveVerificationCookieUrl(verificationUrl);
  return snapshot.map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    ...(cookie.domain ? { domain: cookie.domain } : { url: cookieUrl }),
    path: cookie.path ?? '/',
    ...(cookie.expires !== undefined ? { expires: cookie.expires } : {}),
    ...(cookie.httpOnly !== undefined ? { httpOnly: cookie.httpOnly } : {}),
    ...(cookie.secure !== undefined ? { secure: cookie.secure } : {}),
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
    ...(cookie.partitionKey ? { partitionKey: cookie.partitionKey } : {}),
    ...(cookie._crHasCrossSiteAncestor !== undefined ? { _crHasCrossSiteAncestor: cookie._crHasCrossSiteAncestor } : {}),
  }));
}

function mapCookies(cookies: Array<{ name: string; value: string; domain?: string; path?: string; expires?: number; httpOnly?: boolean; secure?: boolean; sameSite?: string }>): XianyuCookieSnapshot {
  return normalizeCookieSnapshot(cookies.map((cookie) => ({ ...cookie, sameSite: cookie.sameSite }))) ?? [];
}

function sanitizeProfileKey(value: string): string {
  const normalized = value.trim().replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 96);
  return normalized || 'default';
}

function normalizeProfileLockKey(profileDir: string): string {
  const absolute = resolve(profileDir);
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

function buildAutomationEvasionScript(): string {
  return `(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => undefined, configurable: true }); } catch {} })();`;
}

function assertVerificationUrl(value: string): void {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    const isGoofishHost = hostname === 'goofish.com' || hostname.endsWith('.goofish.com') || hostname === 'localhost' || hostname === '127.0.0.1';
    const path = `${url.pathname}${url.search}${url.hash}`;
    const isLocalFixture = hostname === 'localhost' || hostname === '127.0.0.1';
    if (!isGoofishHost || (!isLocalFixture && !/punish|captcha|verify|security/i.test(path))) throw new Error('invalid target');
  } catch {
    throw new Error('XIANYU_VERIFICATION_URL_INVALID');
  }
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

async function inspectSilentRenewalPage(page: XianyuVerificationPage): Promise<{ url: string; verificationRequired: boolean; loginRequired: boolean }> {
  const url = page.url();
  const rawBody = await page.evaluate(() => document.body?.innerText?.slice(0, 600) ?? '').catch(() => '');
  const bodyText = typeof rawBody === 'string' ? rawBody : '';
  const verificationRequired = inspectXianyuVerification({ url }, bodyText).required
    || /punish|captcha|_____tmd_____|baxia/i.test(`${url} ${bodyText}`);
  const loginRequired = /login\.taobao\.com|passport\.goofish\.com\/newlogin|qrcode-login/i.test(url)
    || /手机扫码登录|密码登录|请先登录/.test(bodyText);
  return { url, verificationRequired, loginRequired };
}

async function clickQuickEnterButton(page: XianyuVerificationPage): Promise<boolean> {
  const tryClickInTarget = async (target: { evaluate: XianyuVerificationPage['evaluate'] }): Promise<boolean> => {
    try {
      return await target.evaluate(() => {
        const matchText = (el: Element): boolean => {
          const text = (el.textContent ?? '').replace(/\s+/g, '');
          return text === '快速进入' || text === '一键登录' || text === '快捷登录' || text.includes('快速进入');
        };
        const root = document.querySelector('#alibaba-login-box, .login-box, .quick-login, form') ?? document.body;
        if (!root) return false;
        const candidates = [...root.querySelectorAll('button, a, [role="button"], .fm-button, [class*="quick"], [class*="login-btn"]')];
        const targetEl = candidates.find((el) => {
          if (!matchText(el)) return false;
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        });
        if (!targetEl || !(targetEl instanceof HTMLElement)) return false;
        targetEl.click();
        return true;
      });
    } catch {
      return false;
    }
  };

  if (await tryClickInTarget(page)) return true;
  if (typeof page.frames === 'function') {
    for (const frame of page.frames()) {
      const candidate = frame as unknown as { evaluate?: XianyuVerificationPage['evaluate'] };
      if (typeof candidate.evaluate === 'function' && await tryClickInTarget({ evaluate: candidate.evaluate.bind(frame) })) {
        return true;
      }
    }
  }
  return false;
}
