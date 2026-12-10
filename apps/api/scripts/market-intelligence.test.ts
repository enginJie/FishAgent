import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { evaluateCoarseRuleFilter, parseAiAssessment } from '../src/market-deal-evaluator.js';
import { MARKET_MIN_POLL_INTERVAL_SECONDS, type MarketWatchRuleRecord } from '../src/market-domain.js';
import { computeNextMarketRunAt, computeRiskCooldown, isBeijingNightWindow } from '../src/market-rate-limiter.js';
import { extractXianyuItemId } from '../src/market-service.js';
import type { ModelClient } from '../src/model-client.js';
import { mapXianyuMarketSearchPage } from '../src/xianyu-market-mapper.js';
import type { MarketSearchPort } from '../src/xianyu-market-search.js';

function parseSetCookies(setCookieHeaders: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const pair = header.split(';')[0] ?? '';
    const idx = pair.indexOf('=');
    if (idx > 0) result[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
  }
  return result;
}

function parseToolText(result: { content?: unknown }): Record<string, unknown> {
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0] as { text?: string } | undefined;
  assert.ok(first?.text, 'expected MCP tool text content');
  return JSON.parse(first.text) as Record<string, unknown>;
}

test('VS-3 unit: search mapper, URL itemId extraction, low-frequency jitter + Beijing night slowdown, and cooldown ladder', () => {
  const mapped = mapXianyuMarketSearchPage({
    data: {
      resultInfo: { hasNextPage: true },
      resultList: [
        {
          data: {
            item: {
              main: {
                exContent: {
                  itemId: '812345678901',
                  title: 'Mac mini M4 16+256 国行自用 几乎全新',
                  price: [{ text: '¥' }, { text: '3050.5' }],
                  picUrl: 'https://img.alicdn.com/mac-mini-1.jpg',
                  area: '上海',
                  wantNum: '12人想要',
                  userNickName: '个人小王',
                  fishTags: {
                    r1: { tagList: [{ data: { content: '包邮' } }, { data: { content: '信用极好' } }] },
                  },
                },
                clickParam: {
                  args: { seller_id: 'seller_u1', publishTime: 1733800000000 },
                },
              },
            },
          },
        },
        // Duplicate itemId should be deduplicated
        {
          data: {
            item: {
              main: {
                exContent: {
                  itemId: '812345678901',
                  title: '重复条目',
                  price: '3050.5',
                },
              },
            },
          },
        },
      ],
    },
  });

  assert.equal(mapped.items.length, 1);
  assert.equal(mapped.hasMore, true);
  assert.equal(mapped.items[0]!.externalItemId, '812345678901');
  assert.equal(mapped.items[0]!.priceMinor, 305050);
  assert.equal(mapped.items[0]!.freeShipping, true);
  assert.equal(mapped.items[0]!.wantCount, 12);
  assert.equal(mapped.items[0]!.sellerCreditLabel, '信用极好');
  assert.equal(mapped.items[0]!.itemUrl, 'https://www.goofish.com/item?id=812345678901');

  assert.equal(extractXianyuItemId('https://www.goofish.com/item?id=9988776655&spm=a21ybx'), '9988776655');
  assert.equal(extractXianyuItemId('https://m.tb.cn/item/1122334455'), '1122334455');
  assert.equal(extractXianyuItemId('7766554433'), '7766554433');
  assert.equal(extractXianyuItemId('not-an-id'), undefined);

  // Beijing daytime: 14:00 CST = 06:00 UTC
  const dayNow = new Date('2026-12-10T06:00:00.000Z');
  assert.equal(isBeijingNightWindow(dayNow), false);
  const nextDay = Date.parse(computeNextMarketRunAt({ pollIntervalSeconds: 420, nightSlowdownEnabled: true, now: dayNow, random: () => 0.5 }));
  assert.equal((nextDay - dayNow.getTime()) / 1000, 420);

  // Floor enforced even if lower value passed
  const nextFloored = Date.parse(computeNextMarketRunAt({ pollIntervalSeconds: 30, nightSlowdownEnabled: false, now: dayNow, random: () => 0 }));
  assert.equal((nextFloored - dayNow.getTime()) / 1000, MARKET_MIN_POLL_INTERVAL_SECONDS);

  // Beijing nighttime: 02:00 CST = 18:00 UTC previous day -> 3.5x slowdown
  const nightNow = new Date('2026-12-10T18:00:00.000Z');
  assert.equal(isBeijingNightWindow(nightNow), true);
  const nextNight = Date.parse(computeNextMarketRunAt({ pollIntervalSeconds: 420, nightSlowdownEnabled: true, now: nightNow, random: () => 0.5 }));
  assert.equal((nextNight - nightNow.getTime()) / 1000, Math.round(420 * 3.5));

  // Cooldown ladder: 30m -> 120m -> 720m + pause
  assert.deepEqual(computeRiskCooldown(1, dayNow), { cooldownUntil: new Date(dayNow.getTime() + 30 * 60_000).toISOString(), shouldPauseRules: false, minutes: 30 });
  assert.deepEqual(computeRiskCooldown(2, dayNow), { cooldownUntil: new Date(dayNow.getTime() + 120 * 60_000).toISOString(), shouldPauseRules: false, minutes: 120 });
  assert.deepEqual(computeRiskCooldown(3, dayNow), { cooldownUntil: new Date(dayNow.getTime() + 720 * 60_000).toISOString(), shouldPauseRules: true, minutes: 720 });
});

test('VS-3 unit: coarse filter catches exclude keywords, merchant accounts, minPrice placeholders, and discount thresholds', () => {
  const baseRule: MarketWatchRuleRecord = {
    id: 'rule-1',
    adminId: 'admin-1',
    monitorAccountId: 'acc-1',
    name: 'Mac mini M4',
    ruleType: 'keyword_search',
    enabled: true,
    queryKeyword: 'Mac mini M4',
    excludeKeywords: ['定金', '空盒', '坏'],
    minPriceMinor: 150000,
    maxPriceMinor: 330000,
    discountThresholdPct: 15,
    freeShippingOnly: false,
    personalSellerOnly: true,
    pollIntervalSeconds: 420,
    nightSlowdownEnabled: true,
    aiFilterEnabled: true,
    aiMinScore: 70,
    actionMode: 'notify_only',
    inquireMaxPerDay: 0,
    nextRunAt: new Date().toISOString(),
    consecutiveFailures: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  assert.equal(
    evaluateCoarseRuleFilter({ rule: baseRule, candidate: { title: 'Mac mini M4 定金链接', priceMinor: 200000 } }).passed,
    false,
  );
  assert.equal(
    evaluateCoarseRuleFilter({ rule: baseRule, candidate: { title: 'Mac mini M4 自用', priceMinor: 100 } }).reason,
    'below_min_price_placeholder',
  );
  assert.equal(
    evaluateCoarseRuleFilter({ rule: baseRule, candidate: { title: 'Mac mini M4 自用', priceMinor: 280000 }, sellerItemCount: 80 }).reason,
    'merchant_high_item_count',
  );
  const hit = evaluateCoarseRuleFilter({
    rule: baseRule,
    candidate: { title: 'Mac mini M4 16+256 个人出', priceMinor: 290000 },
    benchmark: {
      id: 'bm-1',
      adminId: 'admin-1',
      ruleId: 'rule-1',
      keywordNorm: 'mac mini m4',
      windowDays: 7,
      sampleCount: 10,
      activeMedianMinor: 360000,
      activeP25Minor: 340000,
      activeP10Minor: 310000,
      computedAt: new Date().toISOString(),
    },
  });
  assert.equal(hit.passed, true);
  assert.equal(hit.eventKind, 'below_benchmark');
  assert.ok((hit.discountPct ?? 0) > 19);

  const parsedAi = parseAiAssessment('```json\n{"isGenuineDeal":true,"realPriceMinor":290000,"conditionGrade":"99新","isAccessoryOrBoxOnly":false,"isDepositOrPlaceholder":false,"hasDefectOrRepair":false,"riskFlags":[],"score":88,"summary":"个人自用箱说全，明显低于市场中位价。"}\n```');
  assert.equal(parsedAi?.score, 88);
  assert.equal(parsedAi?.isGenuineDeal, true);
});

test('VS-3 E2E: low-freq scan, historical snapshots, 7d/30d benchmarks, AI fake-low-price filter, WeCom + Hermes notification, product draft conversion, cooldown, and MCP market_* tools', async () => {
  const wecomCalls: Array<{ url: string; body?: string }> = [];
  const notificationFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    wecomCalls.push({ url, body });
    if (url.includes('/cgi-bin/gettoken')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', access_token: 'wecom-token-vs3', expires_in: 7200 }), { status: 200 });
    }
    if (url.includes('/cgi-bin/message/send')) {
      return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: `wecom-msg-${wecomCalls.length}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  let scanRound = 0;
  let triggerRiskOnNextSearch = false;

  const stubSearchPort: MarketSearchPort = {
    async searchItems() {
      if (triggerRiskOnNextSearch) {
        return {
          success: false,
          items: [],
          hasMore: false,
          errorCode: 'RGV587_ERROR',
          message: 'RGV587::哎哟喂,被挤爆啦,请稍后重试',
          riskTriggered: true,
        };
      }
      scanRound += 1;
      const genuinePrice = scanRound === 1 ? 295000 : 275000; // Price drops ¥200 on round 2
      return {
        success: true,
        hasMore: false,
        riskTriggered: false,
        items: [
          {
            externalItemId: '900001001',
            title: 'Mac mini M4 16+256 国行个人自用 在保',
            priceMinor: genuinePrice,
            imageUrls: ['https://img.alicdn.com/genuine-mac.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=900001001',
            city: '杭州',
            freeShipping: true,
            wantCount: 8,
            sellerRef: 'seller_good',
            sellerNickname: '西湖个人卖家',
            sellerCreditLabel: '信用极好',
          },
          {
            externalItemId: '900001002',
            title: 'Mac mini M4 16+256 几乎全新 2000急出',
            priceMinor: 200000,
            imageUrls: ['https://img.alicdn.com/fake-deposit.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=900001002',
            city: '深圳',
            freeShipping: true,
            wantCount: 30,
            sellerRef: 'seller_trap',
            sellerNickname: '闲鱼用户88',
          },
          {
            externalItemId: '900001003',
            title: 'Mac mini M4 16+256 正常行情价',
            priceMinor: 370000,
            imageUrls: ['https://img.alicdn.com/normal-mac.jpg'],
            itemUrl: 'https://www.goofish.com/item?id=900001003',
            city: '北京',
            freeShipping: true,
            wantCount: 3,
            sellerRef: 'seller_norm1',
            sellerNickname: '朝阳老张',
          },
          {
            externalItemId: '900001004',
            title: 'Mac mini M4 16+256 带发票',
            priceMinor: 390000,
            imageUrls: [],
            itemUrl: 'https://www.goofish.com/item?id=900001004',
            city: '上海',
            freeShipping: true,
            wantCount: 5,
            sellerRef: 'seller_norm2',
            sellerNickname: '浦东小李',
          },
        ],
      };
    },
    async fetchItemDetail({ externalItemId }) {
      if (externalItemId === '900001001') {
        const price = scanRound <= 1 ? 295000 : 275000;
        return {
          success: true,
          soldOrRemoved: false,
          riskTriggered: false,
          detail: {
            externalItemId,
            title: 'Mac mini M4 16+256 国行个人自用 在保',
            description: '今年京东自营购买，箱说票齐全，无拆无修，顺丰包邮，支持验货。',
            priceMinor: price,
            imageUrls: ['https://img.alicdn.com/genuine-mac.jpg'],
            wantCount: 9,
            browseCount: 180,
            seller: { sellerId: 'seller_good', nickname: '西湖个人卖家', city: '杭州', soldCount: 15, itemCount: 3, goodRemarkCount: 15, badRemarkCount: 0 },
          },
        };
      }
      if (externalItemId === '900001002') {
        return {
          success: true,
          soldOrRemoved: false,
          riskTriggered: false,
          detail: {
            externalItemId,
            title: 'Mac mini M4 16+256 几乎全新 2000急出',
            description: '2000只是预付款，全款3680元，拍下不退，不看详情勿拍。',
            priceMinor: 200000,
            imageUrls: ['https://img.alicdn.com/fake-deposit.jpg'],
            wantCount: 31,
            browseCount: 500,
            seller: { sellerId: 'seller_trap', nickname: '闲鱼用户88', city: '深圳', soldCount: 2, itemCount: 4, goodRemarkCount: 2, badRemarkCount: 1 },
          },
        };
      }
      if (externalItemId === '900009999') {
        return {
          success: true,
          soldOrRemoved: false,
          riskTriggered: false,
          detail: {
            externalItemId,
            title: '索尼 A7C2 机身 个人一手',
            description: '快门 2000 次，无磕碰，箱说全。',
            priceMinor: 1120000,
            imageUrls: ['https://img.alicdn.com/a7c2.jpg'],
            wantCount: 14,
            browseCount: 260,
            seller: { sellerId: 'seller_cam', nickname: '摄影小白', city: '成都', soldCount: 8, itemCount: 2, goodRemarkCount: 8, badRemarkCount: 0 },
          },
        };
      }
      return { success: false, soldOrRemoved: true, riskTriggered: false, errorCode: 'ITEM_NOT_FOUND', message: '已下架' };
    },
  };

  const stubModelClient: ModelClient = {
    supportsWebSearch: false,
    supportsStructuredOutput: true,
    async complete(req) {
      const userMsg = req.messages.find((m) => m.role === 'user');
      const text = typeof userMsg?.content === 'string'
        ? userMsg.content
        : (userMsg?.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('\n');
      if (text.includes('预付款') || text.includes('全款3680')) {
        return {
          model: 'stub-vision-v1',
          content: JSON.stringify({
            isGenuineDeal: false,
            realPriceMinor: 368000,
            conditionGrade: '未知',
            isAccessoryOrBoxOnly: false,
            isDepositOrPlaceholder: true,
            hasDefectOrRepair: false,
            riskFlags: ['预付款占位', '真实全款高于上限'],
            score: 12,
            summary: '伪低价陷阱：2000元为预付款，正文写明全款3680元。',
          }),
        };
      }
      return {
        model: 'stub-vision-v1',
        content: JSON.stringify({
          isGenuineDeal: true,
          realPriceMinor: 295000,
          conditionGrade: '99新在保',
          isAccessoryOrBoxOnly: false,
          isDepositOrPlaceholder: false,
          hasDefectOrRepair: false,
          riskFlags: [],
          score: 91,
          summary: '个人自用国行在保无拆修，箱说全且明显低于市场中位价，推荐立即查看。',
        }),
      };
    },
  };

  const config = loadConfig({
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '0',
    ALLOW_IN_MEMORY: 'true',
    COOKIE_SECURE: 'false',
    XIANYU_QR_MODE: 'stub',
    XIANYU_PASSWORD_LOGIN_ENABLED: 'false',
    AUTO_REPLY_MODEL_ENABLED: 'false',
    AUTO_REPLY_SEND_MODE: 'simulate',
    PUBLIC_WEB_URL: 'https://fish.example.com',
  });
  const runtime = createApp(config, {
    notificationFetch,
    marketSearchPort: stubSearchPort,
    marketModelClientResolver: async () => stubModelClient,
  });
  await runtime.listen();
  const addr = runtime.server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Bootstrap admin & create connected Xianyu account
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'vs3-boot' },
      body: JSON.stringify({ email: 'vs3@example.com', password: 'Password123!', displayName: '选品站长' }),
    });
    assert.equal(bootRes.status, 200);
    const cookies = parseSetCookies(bootRes.headers.getSetCookie());
    const cookie = `session_id=${cookies.session_id}; csrf_token=${cookies.csrf_token}`;
    const csrf = cookies.csrf_token!;

    const accRes = await fetch(`${baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf, 'idempotency-key': 'vs3-acc' },
      body: JSON.stringify({ platform: 'xianyu', sellerRef: 'vs3_seller', displayName: '我的闲鱼主号' }),
    });
    const accountId = ((await accRes.json()) as { data: { id: string } }).data.id;

    // 2. Configure dual WeChat channels: 微工作台 (wecom_app) + Hermes inbox (hermes_inbox)
    const wecomChRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: '微工作台秒推',
        kind: 'wecom_app',
        config: { corpId: 'wwvs3123456', agentId: 1000010, toUser: '@all', msgType: 'news' },
        secret: 'wecom-secret-vs3',
        eventTypes: ['market.deal_found', 'market.price_drop', 'account.risk'],
      }),
    });
    assert.equal(wecomChRes.status, 201);

    const hermesChRes = await fetch(`${baseUrl}/api/v1/notifications/channels`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Hermes Weixin Gateway',
        kind: 'hermes_inbox',
        config: { label: 'Hermes' },
        eventTypes: ['market.deal_found', 'market.price_drop', 'account.risk'],
      }),
    });
    assert.equal(hermesChRes.status, 201);
    const hermesChannelId = ((await hermesChRes.json()) as { data: { channel: { id: string } } }).data.channel.id;

    // 3. Account scan disabled by default -> creating rule must fail with 409 MARKET_ACCOUNT_SCAN_DISABLED
    const blockedRuleRes = await fetch(`${baseUrl}/api/v1/market/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        monitorAccountId: accountId,
        name: 'Mac mini M4 捡漏',
        ruleType: 'keyword_search',
        queryKeyword: 'Mac mini M4',
        minPriceMinor: 150000,
        maxPriceMinor: 330000,
        pollIntervalSeconds: 420,
      }),
    });
    assert.equal(blockedRuleRes.status, 409);
    assert.equal(((await blockedRuleRes.json()) as { error: { code: string } }).error.code, 'MARKET_ACCOUNT_SCAN_DISABLED');

    // Enable low-frequency scan on the account
    const policyRes = await fetch(`${baseUrl}/api/v1/accounts/${accountId}/market-policy`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ allowMarketScan: true }),
    });
    assert.equal(policyRes.status, 200);
    assert.equal(((await policyRes.json()) as { data: { policy: { allowMarketScan: boolean } } }).data.policy.allowMarketScan, true);

    // Sub-180s poll interval must be rejected
    const tooFastRes = await fetch(`${baseUrl}/api/v1/market/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        monitorAccountId: accountId,
        name: '过快规则',
        ruleType: 'keyword_search',
        queryKeyword: 'Mac mini M4',
        pollIntervalSeconds: 60,
      }),
    });
    assert.equal(tooFastRes.status, 422);

    // Create valid low-frequency watch rule
    const createRuleRes = await fetch(`${baseUrl}/api/v1/market/rules`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        monitorAccountId: accountId,
        name: 'Mac mini M4 捡漏',
        ruleType: 'keyword_search',
        queryKeyword: 'Mac mini M4',
        excludeKeywords: ['定金', '空盒'],
        minPriceMinor: 150000,
        maxPriceMinor: 330000,
        pollIntervalSeconds: 420,
        aiFilterEnabled: true,
        aiMinScore: 70,
      }),
    });
    assert.equal(createRuleRes.status, 201);
    const ruleId = ((await createRuleRes.json()) as { data: { rule: { id: string } } }).data.rule.id;

    // 4. Execute Round 1 scan: 4 items observed, 2 coarse hits -> AI rejects fake ¥2000 deposit, approves ¥2950 genuine deal
    const run1Res = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/run-now`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: '{}',
    });
    assert.equal(run1Res.status, 200);
    const run1 = ((await run1Res.json()) as { data: { summary: { scannedCount: number; snapshotsWritten: number; detailsFetched: number; dealsCreated: number; notifiedCount: number } } }).data.summary;
    assert.equal(run1.scannedCount, 4);
    assert.equal(run1.snapshotsWritten, 4);
    assert.equal(run1.detailsFetched, 2);
    assert.equal(run1.dealsCreated, 2);
    assert.equal(run1.notifiedCount, 1);

    // Flush notification dispatch worker -> WeCom news card must be sent with picurl for the genuine deal ONLY
    await runtime.notificationDispatchWorker.pollOnce();
    const sendCalls = wecomCalls.filter((c) => c.url.includes('/cgi-bin/message/send'));
    assert.equal(sendCalls.length, 1);
    const wecomPayload = JSON.parse(sendCalls[0]!.body ?? '{}') as { msgtype: string; news?: { articles: Array<{ title: string; picurl: string; url: string }> } };
    assert.equal(wecomPayload.msgtype, 'news');
    assert.match(wecomPayload.news?.articles[0]?.title ?? '', /Mac mini M4/);
    assert.equal(wecomPayload.news?.articles[0]?.picurl, 'https://img.alicdn.com/genuine-mac.jpg');
    assert.equal(wecomPayload.news?.articles[0]?.url, 'https://www.goofish.com/item?id=900001001');

    // Verify deals list: 1 passed (notified) + 1 rejected (filtered_out)
    const dealsRes = await fetch(`${baseUrl}/api/v1/market/deals?ruleId=${ruleId}`, { headers: { cookie } });
    const deals = ((await dealsRes.json()) as { data: { items: Array<{ id: string; aiStatus: string; actionStatus: string; item?: { externalItemId: string } }> } }).data.items;
    assert.equal(deals.length, 2);
    const passedDeal = deals.find((d) => d.aiStatus === 'passed');
    const rejectedDeal = deals.find((d) => d.aiStatus === 'rejected');
    assert.ok(passedDeal);
    assert.equal(passedDeal.actionStatus, 'notified');
    assert.equal(passedDeal.item?.externalItemId, '900001001');
    assert.ok(rejectedDeal);
    assert.equal(rejectedDeal.actionStatus, 'filtered_out');
    assert.equal(rejectedDeal.item?.externalItemId, '900001002');

    // Verify 7d & 30d market price benchmarks computed
    const bmRes = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/benchmark`, { headers: { cookie } });
    assert.equal(bmRes.status, 200);
    const benchmarks = ((await bmRes.json()) as { data: { benchmarks: Array<{ windowDays: number; sampleCount: number; activeMedianMinor?: number }> } }).data.benchmarks;
    const bm7 = benchmarks.find((b) => b.windowDays === 7);
    const bm30 = benchmarks.find((b) => b.windowDays === 30);
    assert.ok(bm7 && bm7.sampleCount >= 3);
    assert.ok(bm30 && bm30.sampleCount >= 3);
    // Genuine prices observed: 295000, 370000, 390000 (200000 may be excluded once marked rejected on next recompute)
    assert.ok((bm7.activeMedianMinor ?? 0) >= 295000);

    // 5. Execute Round 2 scan: 900001001 drops ¥2950 -> ¥2750, others unchanged -> only 1 new snapshot written & price_drop notified
    const run2Res = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/run-now`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: '{}',
    });
    const run2 = ((await run2Res.json()) as { data: { summary: { snapshotsWritten: number; notifiedCount: number } } }).data.summary;
    assert.equal(run2.snapshotsWritten, 1);
    assert.equal(run2.notifiedCount, 1);

    const historyRes = await fetch(`${baseUrl}/api/v1/market/items/900001001/price-history`, { headers: { cookie } });
    assert.equal(historyRes.status, 200);
    const historyBody = ((await historyRes.json()) as { data: { item: { currentPriceMinor: number; lowestPriceMinor: number; highestPriceMinor: number; priceChangeCount: number }; snapshots: Array<{ priceMinor: number; changeKind: string }> } }).data;
    assert.equal(historyBody.item.currentPriceMinor, 275000);
    assert.equal(historyBody.item.lowestPriceMinor, 275000);
    assert.equal(historyBody.item.highestPriceMinor, 295000);
    assert.equal(historyBody.item.priceChangeCount, 1);
    assert.equal(historyBody.snapshots.length, 2);
    assert.equal(historyBody.snapshots[1]!.changeKind, 'price_drop');

    // 6. Convert passed deal into seller product draft
    const convertRes = await fetch(`${baseUrl}/api/v1/market/deals/${passedDeal.id}/convert-to-product-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({ targetAccountId: accountId }),
    });
    assert.equal(convertRes.status, 201);
    const converted = ((await convertRes.json()) as { data: { deal: { actionStatus: string; convertedProductId?: string }; product: { id: string; status: string; knowledgeBase?: string } } }).data;
    assert.equal(converted.deal.actionStatus, 'converted_draft');
    assert.equal(converted.deal.convertedProductId, converted.product.id);
    assert.equal(converted.product.status, 'draft');
    assert.match(converted.product.knowledgeBase ?? '', /900001001/);

    // 7. MCP Streamable HTTP integration with market_* tools + Hermes inbox consumption
    const keyRes = await fetch(`${baseUrl}/api/v1/auth/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: JSON.stringify({
        name: 'Hermes Market Key',
        scopes: ['market:read', 'market:write', 'notifications:read', 'notifications:write', 'accounts:read'],
        accountIds: [accountId],
      }),
    });
    const apiKeySecret = ((await keyRes.json()) as { data: { secret: string } }).data.secret;

    const mcpClient = new Client({ name: 'hermes-market-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiKeySecret}` } },
    });
    await mcpClient.connect(transport);
    try {
      const toolList = await mcpClient.listTools();
      const names = toolList.tools.map((t) => t.name);
      for (const expected of ['market_search_items', 'market_list_rules', 'market_upsert_rule', 'market_delete_rule', 'market_run_rule_now', 'market_get_item_history', 'market_get_benchmark', 'market_list_deals', 'market_evaluate_item']) {
        assert.ok(names.includes(expected), `missing MCP tool ${expected}`);
      }

      // Query benchmark & item history via MCP
      const mcpBm = parseToolText(await mcpClient.callTool({ name: 'market_get_benchmark', arguments: { ruleId } })) as { benchmarks: unknown[] };
      assert.ok(mcpBm.benchmarks.length >= 2);

      const mcpHist = parseToolText(await mcpClient.callTool({ name: 'market_get_item_history', arguments: { itemIdOrExternalId: '900001001' } })) as { snapshots: unknown[] };
      assert.equal(mcpHist.snapshots.length, 2);

      // Evaluate an arbitrary external Xianyu URL via MCP
      const mcpEval = parseToolText(await mcpClient.callTool({
        name: 'market_evaluate_item',
        arguments: { accountId, externalItemId: 'https://www.goofish.com/item?id=900009999' },
      })) as { item: { externalItemId: string }; evaluation: { status: string; assessment?: { score: number } } };
      assert.equal(mcpEval.item.externalItemId, '900009999');
      assert.equal(mcpEval.evaluation.status, 'passed');

      // Hermes inbox should contain both round 1 new_low_price and round 2 price_drop alerts
      const inboxPolled = parseToolText(await mcpClient.callTool({ name: 'notifications_poll_inbox', arguments: { channelId: hermesChannelId } })) as { items: Array<{ id: string; eventType: string }> };
      assert.equal(inboxPolled.items.length, 2);
      assert.ok(inboxPolled.items.some((e) => e.eventType === 'market.deal_found'));
      assert.ok(inboxPolled.items.some((e) => e.eventType === 'market.price_drop'));

      // market_delete_rule requires explicit confirmed=true
      const unconfirmedDel = await mcpClient.callTool({ name: 'market_delete_rule', arguments: { ruleId, confirmed: false } });
      assert.equal(unconfirmedDel.isError, true);
      assert.equal((parseToolText(unconfirmedDel).error as { code: string }).code, 'CONFIRMATION_REQUIRED');
    } finally {
      await mcpClient.close();
    }

    // 8. Risk signal (RGV587) triggers immediate account cooldown and high-priority account.risk alert
    triggerRiskOnNextSearch = true;
    const riskRunRes = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/run-now`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: '{}',
    });
    const riskSummary = ((await riskRunRes.json()) as { data: { summary: { status: string } } }).data.summary;
    assert.equal(riskSummary.status, 'risk_cooldown');

    const policyAfterRisk = ((await (await fetch(`${baseUrl}/api/v1/accounts/${accountId}/market-policy`, { headers: { cookie } })).json()) as { data: { policy: { marketCooldownUntil?: string } } }).data.policy;
    assert.ok(policyAfterRisk.marketCooldownUntil);
    assert.ok(Date.parse(policyAfterRisk.marketCooldownUntil) > Date.now());

    // Subsequent run during cooldown is skipped without hitting search port
    const skippedRunRes = await fetch(`${baseUrl}/api/v1/market/rules/${ruleId}/run-now`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, 'x-csrf-token': csrf },
      body: '{}',
    });
    assert.equal(((await skippedRunRes.json()) as { data: { summary: { status: string } } }).data.summary.status, 'skipped_cooldown');

    const riskInbox = await runtime.notifications.pollInbox(
      (await runtime.store.listAdminIds())[0]!,
      { channelId: hermesChannelId },
    );
    assert.ok(riskInbox.some((e) => e.eventType === 'account.risk'));
  } finally {
    await runtime.close();
  }
});
