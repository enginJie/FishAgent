import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { XianyuMtopClient, type MtopCredential } from '../src/xianyu-mtop.js';
import {
  XIANYU_HAS_LOGIN_URL,
  XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY,
  XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY,
  XIANYU_LAST_SESSION_RENEW_TIER_KEY,
  XianyuSessionKeepaliveService,
} from '../src/xianyu-session-keepalive.js';
import { refreshXianyuChatRequests } from '../src/xianyu-chat-refresh.js';
import { XianyuVerificationBrowser } from '../src/xianyu-verification-browser.js';
import type { XianyuVerificationBrowserFactory } from '../src/xianyu-browser-port.js';
import { ServiceError } from '../src/services.js';

function jsonResponse(body: unknown, headers: Record<string, string | string[]> = {}, status = 200): Response {
  const responseHeaders = new Headers({ 'content-type': 'application/json' });
  for (const [k, v] of Object.entries(headers)) {
    if (Array.isArray(v)) {
      for (const item of v) responseHeaders.append(k, item);
    } else {
      responseHeaders.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

test('L1 hasLogin.do silently renews expired session, handles subsequent _m_h5_tk rotation, and succeeds without marking account expired', async () => {
  let stored: MtopCredential = {
    id: 'cred-1',
    generation: 1,
    cookieHeader: 'unb=2683455859; cookie2=old_cookie2; _m_h5_tk=oldtok_12345; cna=dev1; XSRF-TOKEN=csrf1',
    metadata: {},
  };
  let failures = 0;
  let hasLoginCalls = 0;
  let mtopCalls = 0;

  const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    if (url.startsWith('https://passport.goofish.com/newlogin/hasLogin.do')) {
      hasLoginCalls += 1;
      const form = new URLSearchParams(String(init?.body ?? ''));
      assert.equal(form.get('hid'), '2683455859');
      assert.equal(form.get('hsiz'), 'old_cookie2');
      assert.equal(form.get('appName'), 'xianyu');
      assert.equal(form.get('fromSite'), '77');
      return jsonResponse(
        { content: { success: true, data: { hasLogin: true } } },
        {
          'set-cookie': [
            'cookie2=fresh_cookie2; Domain=.goofish.com; Path=/; HttpOnly; Secure',
            'sgcookie=fresh_sg; Domain=.goofish.com; Path=/; HttpOnly; Secure',
          ],
        },
      );
    }
    mtopCalls += 1;
    if (mtopCalls === 1) {
      assert.match(cookie, /cookie2=old_cookie2/);
      return jsonResponse({ ret: ['FAIL_SYS_SESSION_EXPIRED::Session过期'], data: {} });
    }
    if (mtopCalls === 2) {
      // After new cookie2 is issued, _m_h5_tk rotates once cleanly
      assert.match(cookie, /cookie2=fresh_cookie2/);
      return jsonResponse(
        { ret: ['FAIL_SYS_TOKEN_EXOIRED::令牌过期'], data: {} },
        { 'set-cookie': '_m_h5_tk=newtok_67890; Domain=.goofish.com; Path=/; Secure' },
      );
    }
    assert.match(cookie, /cookie2=fresh_cookie2/);
    assert.match(cookie, /_m_h5_tk=newtok_67890/);
    return jsonResponse({ ret: ['SUCCESS::调用成功'], data: { userId: '2683455859' } });
  };

  const keepalive = new XianyuSessionKeepaliveService({
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => mockFetch,
  });

  const mtop = new XianyuMtopClient({
    loadCredential: async () => stored,
    saveCookie: async (_adminId, _accountId, cookieHeader, metadata) => {
      stored = { ...stored, generation: (stored.generation ?? 1) + 1, cookieHeader, metadata: metadata ?? {} };
      return stored;
    },
    onFailure: () => { failures += 1; },
    resolveFetch: async () => mockFetch,
    sessionRenewer: (input) => keepalive.attemptReactiveRenewal(input),
  });

  const result = await mtop.verifyLogin('admin-1', 'acc-1');
  assert.equal(result.success, true);
  assert.equal(failures, 0, 'account failure callback must not fire when L1 renewal succeeds');
  assert.equal(hasLoginCalls, 1);
  assert.equal(mtopCalls, 3);
  assert.match(stored.cookieHeader ?? '', /cookie2=fresh_cookie2/);
  assert.match(stored.cookieHeader ?? '', /_m_h5_tk=newtok_67890/);
  assert.equal(stored.metadata?.[XIANYU_LAST_SESSION_RENEW_TIER_KEY], 'l1_has_login');
  assert.ok(stored.metadata?.[XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY]);
});

test('L1 single-flight coalesces concurrent SESSION_EXPIRED calls and handles 409 credential reload cleanly', async () => {
  let stored: MtopCredential = {
    id: 'cred-1',
    generation: 1,
    cookieHeader: 'unb=2683455859; cookie2=stale_c2; _m_h5_tk=tok_1',
    metadata: {},
  };
  let hasLoginCalls = 0;

  const mockFetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const cookie = new Headers(init?.headers).get('cookie') ?? '';
    if (url === XIANYU_HAS_LOGIN_URL) {
      hasLoginCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return jsonResponse(
        { content: { success: true, data: { hasLogin: true } } },
        { 'set-cookie': 'cookie2=renewed_c2; Domain=.goofish.com; Path=/; HttpOnly' },
      );
    }
    if (cookie.includes('cookie2=stale_c2')) {
      return jsonResponse({ ret: ['FAIL_SYS_SESSION_EXPIRED::Session过期'], data: {} });
    }
    return jsonResponse({ ret: ['SUCCESS::调用成功'], data: { userId: '2683455859' } });
  };

  const keepalive = new XianyuSessionKeepaliveService({
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => mockFetch,
  });

  const mtop = new XianyuMtopClient({
    loadCredential: async () => structuredClone(stored),
    saveCookie: async (_adminId, _accountId, cookieHeader, metadata, expected) => {
      if (expected?.generation !== stored.generation) {
        throw new ServiceError(409, 'XIANYU_VERIFICATION_CREDENTIAL_CHANGED', '凭证已变化');
      }
      stored = { ...stored, generation: (stored.generation ?? 1) + 1, cookieHeader, metadata: metadata ?? {} };
      return stored;
    },
    resolveFetch: async () => mockFetch,
    sessionRenewer: (input) => keepalive.attemptReactiveRenewal(input),
  });

  const results = await Promise.all([
    mtop.verifyLogin('admin-1', 'acc-1'),
    mtop.verifyLogin('admin-1', 'acc-1'),
    mtop.verifyLogin('admin-1', 'acc-1'),
  ]);
  assert.equal(hasLoginCalls, 1, '3 concurrent SESSION_EXPIRED calls must coalesce into 1 hasLogin.do request');
  for (const r of results) assert.equal(r.success, true);
});

test('L1 rejects cross-account identity mismatch and enforces failure cooldown without spamming passport', async () => {
  let now = 1_700_000_000_000;
  let hasLoginCalls = 0;

  const keepalive = new XianyuSessionKeepaliveService({
    now: () => now,
    l1FailureCooldownMs: 5 * 60_000,
    browserRenewEnabled: false,
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => async () => {
      hasLoginCalls += 1;
      return jsonResponse(
        { content: { success: true, data: { hasLogin: true } } },
        {
          'set-cookie': [
            'unb=9999999999; Domain=.goofish.com; Path=/',
            'cookie2=wrong_user_c2; Domain=.goofish.com; Path=/',
          ],
        },
      );
    },
  });

  const first = await keepalive.attemptReactiveRenewal({
    adminId: 'admin-1',
    accountId: 'acc-1',
    cookieHeader: 'unb=2683455859; cookie2=old_c2; _m_h5_tk=tok_1',
  });
  assert.equal(first.renewed, false);
  assert.equal(first.reason, 'identity_mismatch');
  assert.equal(hasLoginCalls, 1);

  // Within 5-minute cooldown, second call must not hit passport again
  now += 60_000;
  const second = await keepalive.attemptReactiveRenewal({
    adminId: 'admin-1',
    accountId: 'acc-1',
    cookieHeader: 'unb=2683455859; cookie2=old_c2; _m_h5_tk=tok_1',
  });
  assert.equal(second.renewed, false);
  assert.equal(second.reason, 'l1_cooldown_active');
  assert.equal(hasLoginCalls, 1);
});

test('L1 verification challenge short-circuits cleanly and never launches L2 headless Chrome', async () => {
  let l2Calls = 0;
  const keepalive = new XianyuSessionKeepaliveService({
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => async () => jsonResponse({
      content: { success: false, data: { iframeRedirectUrl: 'https://h5api.m.goofish.com/_____tmd_____/punish' } },
    }),
    verificationBrowser: {
      enabled: true,
      attemptSilentSessionRenewal: async () => {
        l2Calls += 1;
        return { renewed: true, cookieSnapshot: [] };
      },
    },
  });

  const result = await keepalive.attemptReactiveRenewal({
    adminId: 'admin-1',
    accountId: 'acc-1',
    cookieHeader: 'unb=2683455859; cookie2=old_c2; _m_h5_tk=tok_1',
  });
  assert.equal(result.renewed, false);
  assert.equal(result.verificationRequired, true);
  assert.equal(l2Calls, 0, 'L2 headless Chrome must not run when L1 reports verificationRequired');
});

test('L2 persistent Chrome /bought quick-enter recovers session when L1 fails, enforces 30m cooldown, and checks unb identity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fishagent-l2-renew-'));
  try {
    let now = 1_700_000_000_000;
    let browserLaunches = 0;
    let currentBrowserUser = '2683455859';
    let currentUrl = 'https://www.goofish.com/bought';

    const fakeFactory: XianyuVerificationBrowserFactory = {
      launchPersistentContext: async () => {
        browserLaunches += 1;
        let clicked = false;
        const page = {
          url: () => currentUrl,
          goto: async (url: string) => { currentUrl = url; },
          evaluate: async (fn: (...args: unknown[]) => unknown) => {
            const src = String(fn);
            if (src.includes('alibaba-login-box')) {
              clicked = true;
              return true;
            }
            return '我的买到的宝贝';
          },
          frames: () => [],
          on: () => undefined,
          off: () => undefined,
          mouse: { move: async () => undefined, down: async () => undefined, up: async () => undefined },
          close: async () => undefined,
        };
        return {
          addInitScript: async () => undefined,
          addCookies: async () => undefined,
          cookies: async () => clicked
            ? [
                { name: 'unb', value: currentBrowserUser, domain: '.goofish.com', path: '/' },
                { name: 'cookie2', value: 'chrome_fresh_c2', domain: '.goofish.com', path: '/', httpOnly: true, secure: true },
                { name: '_m_h5_tk', value: 'chrome_tok_999', domain: '.goofish.com', path: '/', secure: true },
              ]
            : [],
          pages: () => [page as never],
          newPage: async () => page as never,
          close: async () => undefined,
        };
      },
    };

    const browser = new XianyuVerificationBrowser({
      mode: 'launch',
      userDataDir: dir,
      browserFactory: fakeFactory,
    });

    const keepalive = new XianyuSessionKeepaliveService({
      now: () => now,
      l2CooldownMs: 30 * 60_000,
      resolveExpectedUserId: async () => '2683455859',
      resolveFetch: async () => async () => jsonResponse({ content: { success: false } }, {}, 200),
      verificationBrowser: browser,
    });

    const recovered = await keepalive.attemptReactiveRenewal({
      adminId: 'admin-1',
      accountId: 'acc-l2',
      cookieHeader: 'unb=2683455859; cookie2=dead_c2; _m_h5_tk=old_1',
    });
    assert.equal(recovered.renewed, true);
    assert.equal(recovered.tier, 'l2_browser_quick_enter');
    assert.match(recovered.cookieHeader ?? '', /cookie2=chrome_fresh_c2/);
    assert.equal(recovered.metadata?.[XIANYU_LAST_SESSION_RENEW_TIER_KEY], 'l2_browser_quick_enter');
    assert.equal(browserLaunches, 1);

    // Second attempt 5 minutes later must respect 30-minute L2 cooldown
    now += 5 * 60_000;
    const cooled = await keepalive.attemptReactiveRenewal({
      adminId: 'admin-1',
      accountId: 'acc-l2',
      cookieHeader: 'unb=2683455859; cookie2=dead_c2; _m_h5_tk=old_1',
    });
    assert.equal(cooled.renewed, false);
    assert.equal(cooled.reason, 'l2_cooldown_active');
    assert.equal(browserLaunches, 1);

    // After cooldown expires, mismatched browser unb must be rejected fail-closed
    now += 31 * 60_000;
    currentBrowserUser = '1111111111';
    const mismatch = await keepalive.attemptReactiveRenewal({
      adminId: 'admin-1',
      accountId: 'acc-l2',
      cookieHeader: 'unb=2683455859; cookie2=dead_c2; _m_h5_tk=old_1',
    });
    assert.equal(mismatch.renewed, false);
    assert.equal(mismatch.reason, 'SESSION_RENEW_IDENTITY_MISMATCH');
    assert.equal(browserLaunches, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('dual-tier periodic refresh throttles pc.login.token to 12h while proactively warming cookie2 via hasLogin.do every 3h', async () => {
  const t0 = Date.parse('2026-12-14T00:00:00.000Z');
  let verifyCalls = 0;
  let tokenCalls = 0;
  let passportCalls = 0;

  const mtop = {
    createCredentialSession: (_adminId: string, _accountId: string, cred: MtopCredential) => {
      const snap = { ...cred, metadata: { ...cred.metadata } };
      return {
        client: {
          verifyLogin: async () => {
            verifyCalls += 1;
            return { success: true, response: { data: { userId: '2683455859' } }, cookieHeader: snap.cookieHeader };
          },
          fetchImToken: async () => {
            tokenCalls += 1;
            return { success: true, accessToken: `tok-${tokenCalls}`, cookieHeader: snap.cookieHeader };
          },
        },
        getCredential: () => snap,
      };
    },
  };

  const account = { id: 'acc-1', platformUserId: '2683455859', sellerRef: '2683455859' } as never;
  const passportKeepalive = async ({ cookieHeader, metadata }: { cookieHeader: string; metadata?: Record<string, string> }) => {
    passportCalls += 1;
    return {
      renewed: true,
      cookieHeader: cookieHeader.replace(/cookie2=[^;]+/, `cookie2=warm_${passportCalls}`),
      metadata: { ...(metadata ?? {}), [XIANYU_LAST_PASSPORT_KEEPALIVE_AT_KEY]: new Date(t0 + passportCalls * 3_600_000).toISOString() },
    };
  };

  // T+0.5h after login: first run has no lastImTokenRefreshAt -> rotates token once; login is <3h old -> skips passport keepalive
  const cred0 = {
    cookieHeader: 'unb=2683455859; cookie2=init_c2; _m_h5_tk=t_1',
    accessToken: 'initial-access',
    deviceId: 'dev-1',
    createdAt: new Date(t0).toISOString(),
    metadata: {},
  } as never;
  const r1 = await refreshXianyuChatRequests(mtop as never, 'admin-1', account, cred0, {
    now: t0 + 30 * 60_000,
    tokenRotateMinIntervalMs: 12 * 60 * 60_000,
    passportKeepaliveIntervalMs: 3 * 60 * 60_000,
    passportKeepalive,
  });
  assert.equal(r1.tokenRotated, true);
  assert.equal(r1.passportRenewed, false);
  assert.equal(r1.accessToken, 'tok-1');
  assert.equal(tokenCalls, 1);
  assert.equal(passportCalls, 0);
  assert.ok(r1.metadata[XIANYU_LAST_IM_TOKEN_REFRESH_AT_KEY]);

  // T+1.5h: token is fresh (<12h) and passport anchor is fresh (<3h) -> ONLY verifyLogin runs!
  const cred1 = { ...cred0, cookieHeader: r1.cookieHeader, accessToken: r1.accessToken, metadata: r1.metadata } as never;
  const r2 = await refreshXianyuChatRequests(mtop as never, 'admin-1', account, cred1, {
    now: t0 + 90 * 60_000,
    tokenRotateMinIntervalMs: 12 * 60 * 60_000,
    passportKeepaliveIntervalMs: 3 * 60 * 60_000,
    passportKeepalive,
  });
  assert.equal(r2.tokenRotated, false);
  assert.equal(r2.passportRenewed, false);
  assert.equal(r2.accessToken, 'tok-1');
  assert.equal(tokenCalls, 1, 'pc.login.token must be skipped while fresh');
  assert.equal(passportCalls, 0);

  // T+3.5h: passport keepalive IS due (>3h), token still fresh (<12h) -> hasLogin.do runs, pc.login.token skipped!
  const r3 = await refreshXianyuChatRequests(mtop as never, 'admin-1', account, cred1, {
    now: t0 + 210 * 60_000,
    tokenRotateMinIntervalMs: 12 * 60 * 60_000,
    passportKeepaliveIntervalMs: 3 * 60 * 60_000,
    passportKeepalive,
  });
  assert.equal(r3.tokenRotated, false);
  assert.equal(r3.passportRenewed, true);
  assert.match(r3.cookieHeader, /cookie2=warm_1/);
  assert.equal(tokenCalls, 1);
  assert.equal(passportCalls, 1);

  // T+13h: token rotation IS due (>=12h) -> pc.login.token rotates cleanly using warmed cookies!
  const cred3 = { ...cred1, cookieHeader: r3.cookieHeader, metadata: r3.metadata } as never;
  const r4 = await refreshXianyuChatRequests(mtop as never, 'admin-1', account, cred3, {
    now: t0 + 13 * 60 * 60_000,
    tokenRotateMinIntervalMs: 12 * 60 * 60_000,
    passportKeepaliveIntervalMs: 3 * 60 * 60_000,
    passportKeepalive,
  });
  assert.equal(r4.tokenRotated, true);
  assert.equal(r4.accessToken, 'tok-2');
  assert.equal(tokenCalls, 2);
  assert.equal(verifyCalls, 4);
});

test('L1 rejects when Set-Cookie clears cookie2 instead of renewing it', async () => {
  const keepalive = new XianyuSessionKeepaliveService({
    browserRenewEnabled: false,
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => async () => jsonResponse(
      { content: { success: true, data: { hasLogin: true } } },
      { 'set-cookie': 'cookie2=; Domain=.goofish.com; Path=/; Max-Age=0' },
    ),
  });

  const snapshot = [
    { name: 'unb', value: '2683455859', domain: '.goofish.com', path: '/' },
    { name: 'cookie2', value: 'old_c2', domain: '.goofish.com', path: '/' },
  ];
  const res = await keepalive.attemptReactiveRenewal({
    adminId: 'admin-1',
    accountId: 'acc-clear',
    cookieHeader: 'unb=2683455859; cookie2=old_c2',
    cookieSnapshot: snapshot,
  });
  assert.equal(res.renewed, false);
  assert.equal(res.reason, 'cookie2_missing_after_renew');
});

test('L2 browser renewal rejects when returned cookie2 is unchanged from injected stale cookie', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fishagent-l2-stale-'));
  try {
    const fakeFactory: XianyuVerificationBrowserFactory = {
      launchPersistentContext: async () => {
        const page = {
          url: () => 'https://www.goofish.com/bought',
          goto: async () => undefined,
          evaluate: async () => false,
          frames: () => [],
          on: () => undefined,
          off: () => undefined,
          mouse: { move: async () => undefined, down: async () => undefined, up: async () => undefined },
          close: async () => undefined,
        };
        return {
          addInitScript: async () => undefined,
          addCookies: async () => undefined,
          cookies: async () => [
            { name: 'unb', value: '2683455859', domain: '.goofish.com', path: '/' },
            { name: 'cookie2', value: 'dead_c2', domain: '.goofish.com', path: '/' },
            { name: '_m_h5_tk', value: 'old_tok', domain: '.goofish.com', path: '/' },
          ],
          pages: () => [page as never],
          newPage: async () => page as never,
          close: async () => undefined,
        };
      },
    };
    const browser = new XianyuVerificationBrowser({
      mode: 'launch',
      userDataDir: dir,
      browserFactory: fakeFactory,
    });
    const res = await browser.attemptSilentSessionRenewal({
      profileKey: 'acc-stale',
      expectedUserId: '2683455859',
      initialCookieSnapshot: [
        { name: 'unb', value: '2683455859', domain: '.goofish.com', path: '/' },
        { name: 'cookie2', value: 'dead_c2', domain: '.goofish.com', path: '/' },
      ],
    });
    assert.equal(res.renewed, false);
    assert.equal(res.reason, 'browser_cookie2_unchanged');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Codex P2 regression: hasLogin.do with content.success=true but data.hasLogin=false is rejected for both proactive and reactive calls', async () => {
  const keepalive = new XianyuSessionKeepaliveService({
    browserRenewEnabled: false,
    l1FailureCooldownMs: 0,
    passportKeepaliveIntervalMs: 0,
    resolveExpectedUserId: async () => '2683455859',
    resolveFetch: async () => async () => jsonResponse({
      content: { success: true, data: { hasLogin: false } },
    }),
  });

  const proactive = await keepalive.proactivePassportKeepalive({
    adminId: 'admin-1',
    accountId: 'acc-p2',
    cookieHeader: 'unb=2683455859; cookie2=old_c2',
  });
  assert.equal(proactive.renewed, false);
  assert.equal(proactive.reason, 'has_login_rejected');

  const reactive = await keepalive.attemptReactiveRenewal({
    adminId: 'admin-1',
    accountId: 'acc-p2',
    cookieHeader: 'unb=2683455859; cookie2=old_c2',
  });
  assert.equal(reactive.renewed, false);
  assert.equal(reactive.reason, 'has_login_rejected');
});
