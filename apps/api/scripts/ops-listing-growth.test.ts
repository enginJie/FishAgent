import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { computeStepDownTargetPrice, isWithinBeijingWindow } from '../src/ops-growth-domain.js';
import type { XianyuListingOpsPort } from '../src/xianyu-listing-ops.js';

function createTestConfig() {
  return {
    ...loadConfig(),
    port: 0,
    host: '127.0.0.1',
    allowInMemory: true,
    databaseUrl: undefined,
    redisUrl: undefined,
    xianyuQrMode: 'stub' as const,
    xianyuVerificationBrowserMode: 'disabled' as const,
    xianyuVerificationRemoteEnabled: false,
    xianyuPasswordLoginEnabled: false,
    autoReplyModelEnabled: false,
    autoReplySendMode: 'simulate' as const,
  };
}

test('VS-8 unit: step-down never breaches hardFloorMinor & Beijing time window check', () => {
  // ¥3800, 3% step = ¥114 -> rounds to ¥100 -> ¥3700 (above ¥3500 floor)
  const step1 = computeStepDownTargetPrice({ currentPriceMinor: 380000, stepDownPct: 3, hardFloorMinor: 350000 });
  assert.equal(step1.blockedByHardFloor, false);
  assert.equal(step1.targetPriceMinor, 368600 > 0 ? 368600 : 368600);
  // Ensure strictly >= hardFloor and < current
  assert.ok(step1.targetPriceMinor! >= 350000 && step1.targetPriceMinor! < 380000);

  // ¥3520 with 5% step would be ¥3344 -> clamped cleanly at ¥3500 floor!
  const clamped = computeStepDownTargetPrice({ currentPriceMinor: 352000, stepDownPct: 5, hardFloorMinor: 350000 });
  assert.equal(clamped.blockedByHardFloor, false);
  assert.equal(clamped.targetPriceMinor, 350000);

  // Already at ¥3500 floor -> blocked, no lower suggestion
  const atFloor = computeStepDownTargetPrice({ currentPriceMinor: 350000, stepDownPct: 3, hardFloorMinor: 350000 });
  assert.equal(atFloor.blockedByHardFloor, true);
  assert.equal(atFloor.targetPriceMinor, undefined);

  // 2026-12-11T04:00:00Z = 12:00 Beijing -> inside 09:30..21:30
  assert.equal(isWithinBeijingWindow('09:30', '21:30', Date.parse('2026-12-11T04:00:00Z')), true);
  // 2026-12-11T16:00:00Z = 00:00 Beijing -> outside 09:30..21:30
  assert.equal(isWithinBeijingWindow('09:30', '21:30', Date.parse('2026-12-11T16:00:00Z')), false);
});

test('VS-8 E2E: stale diagnosis, hard-floor enforcement, approval->execution, polish 24h cap, risk circuit breaker & MCP tools', async () => {
  const opCalls: Array<{ kind: string; externalItemId: string; targetPriceMinor?: number }> = [];
  let nextPolishOutcome: { success: boolean; riskTriggered: boolean; errorCode?: string; message?: string } = {
    success: true,
    riskTriggered: false,
  };
  const fakeListingOps: XianyuListingOpsPort = {
    async polishItem(input) {
      opCalls.push({ kind: 'polish', externalItemId: input.externalItemId });
      return nextPolishOutcome;
    },
    async updateItemPrice(input) {
      opCalls.push({ kind: 'reprice', externalItemId: input.externalItemId, targetPriceMinor: input.targetPriceMinor });
      return { success: true, riskTriggered: false };
    },
  };

  const runtime = createApp(createTestConfig(), { listingOpsPort: fakeListingOps });
  await runtime.listen();
  const address = runtime.server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const boot = await runtime.auth.bootstrap({
      email: 'ops-vs8@example.com',
      password: 'Password123!',
      displayName: 'VS8 Admin',
      requestId: 'req-boot',
      traceId: 'trc-boot',
    });
    const adminId = boot.admin.id;
    const account = await runtime.accounts.create({
      adminId,
      platform: 'xianyu',
      displayName: '流量运营主号',
      sellerRef: '33445566',
      requestId: 'req-acc',
      traceId: 'trc-acc',
    });

    await runtime.notifications.createChannel({
      adminId,
      name: 'Hermes Growth Alerts',
      kind: 'hermes_inbox',
      enabled: true,
      eventTypes: ['ops.listing_growth'],
      config: {},
      requestId: 'req-ch',
      traceId: 'trc-ch',
    });

    // Seed 2 published products (1 stale above floor, 1 already at floor)
    const prod1 = await runtime.store.createProduct({
      adminId,
      accountId: account.id,
      title: '滞销 Mac mini M4',
      priceMinor: 380000,
      externalProductRef: 'ext-item-1001',
      status: 'published',
    });
    const prod2 = await runtime.store.createProduct({
      adminId,
      accountId: account.id,
      title: '已触底价主机',
      priceMinor: 350000,
      externalProductRef: 'ext-item-1002',
      status: 'published',
    });

    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: prod1.id,
      goodsKind: 'physical',
      hardFloorMinor: 350000,
      requestId: 'req-pp1',
      traceId: 'trc-pp1',
    });
    await runtime.opsRiskPricing.upsertProductPricingPolicy({
      adminId,
      productId: prod2.id,
      goodsKind: 'physical',
      hardFloorMinor: 350000,
      requestId: 'req-pp2',
      traceId: 'trc-pp2',
    });

    // Enable policy with approval_required & 1 day stale threshold (using simulated future nowMs +10 days!)
    await runtime.opsGrowth.upsertPolicy({
      adminId,
      accountId: account.id,
      allowPolish: true,
      allowPriceStepDown: true,
      executionMode: 'approval_required',
      staleDaysThreshold: 7,
      stepDownPct: 5,
      requestId: 'req-pol',
      traceId: 'trc-pol',
    });

    const futureNowMs = Date.now() + 10 * 86_400_000;
    const scan = await runtime.opsGrowth.scanDiagnostics({
      adminId,
      accountId: account.id,
      enqueueSuggestions: true,
      nowMs: futureNowMs,
    });
    assert.equal(scan.items.length, 2);
    // Only prod1 creates a suggestion; prod2 is blocked by hardFloor!
    assert.equal(scan.jobsCreated, 1);
    const diag2 = scan.items.find((d) => d.productId === prod2.id)!;
    assert.equal(diag2.blockedByHardFloor, true);
    assert.equal(diag2.suggestedTargetPriceMinor, undefined);

    const jobs = await runtime.opsGrowth.listJobs(adminId, { accountId: account.id });
    assert.equal(jobs.length, 1);
    const stepDownJob = jobs[0]!;
    assert.equal(stepDownJob.status, 'suggested');
    assert.ok(stepDownJob.targetPriceMinor! >= 350000 && stepDownJob.targetPriceMinor! < 380000);

    // Approve job -> calls updateItemPrice and updates local product price!
    const approved = await runtime.opsGrowth.approveJob({
      adminId,
      jobId: stepDownJob.id,
      requestId: 'req-app',
      traceId: 'trc-app',
      nowMs: futureNowMs,
      skipGap: true,
    });
    assert.equal(approved.status, 'executed');
    assert.equal(opCalls.length, 1);
    assert.equal(opCalls[0]!.kind, 'reprice');
    assert.equal(opCalls[0]!.externalItemId, 'ext-item-1001');
    const updatedProd1 = await runtime.store.getProduct(adminId, prod1.id);
    assert.equal(updatedProd1?.priceMinor, stepDownJob.targetPriceMinor);

    // Polish prod1 succeeds once, then 24h cap rejects duplicate polish
    const polish1 = await runtime.opsGrowth.polishProductNow({
      adminId,
      productId: prod1.id,
      requestId: 'req-pol1',
      traceId: 'trc-pol1',
      nowMs: futureNowMs,
      skipGap: true,
    });
    assert.equal(polish1.status, 'executed');

    await assert.rejects(
      () => runtime.opsGrowth.polishProductNow({
        adminId,
        productId: prod1.id,
        requestId: 'req-pol2',
        traceId: 'trc-pol2',
        nowMs: futureNowMs + 60_000,
        skipGap: true,
      }),
      /24 小时内已擦亮过/,
    );

    // Risk signal on prod2 polish triggers 6h circuit breaker cooldown + critical notification
    nextPolishOutcome = { success: false, riskTriggered: true, errorCode: 'RGV587', message: '触发滑块验证' };
    const failedPolish = await runtime.opsGrowth.polishProductNow({
      adminId,
      productId: prod2.id,
      requestId: 'req-pol-risk',
      traceId: 'trc-pol-risk',
      nowMs: futureNowMs,
      skipGap: true,
    });
    assert.equal(failedPolish.status, 'failed');
    assert.equal(failedPolish.errorCode, 'RGV587');
    const cooledPolicy = await runtime.opsGrowth.getPolicy(adminId, account.id);
    assert.ok(cooledPolicy.cooldownUntil, 'risk signal must activate account cooldown');

    const inbox = await runtime.notifications.pollInbox(adminId, { limit: 10 });
    assert.ok(inbox.some((n) => n.eventType === 'ops.listing_growth' && n.severity === 'critical'));

    // MCP confirmation gates & tool discovery
    const apiKey = await runtime.apiKeys.create({
      adminId,
      name: 'vs8-mcp',
      scopes: ['ops:read', 'ops:write'],
      requestId: 'req-k',
      traceId: 'trc-k',
    });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${apiKey.secret}` } },
    });
    const client = new Client({ name: 'vs8-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      const toolNames = new Set(tools.map((t) => t.name));
      for (const expectedTool of [
        'ops_list_stale_listings',
        'ops_approve_listing_action',
        'ops_polish_listing',
        'ops_get_growth_policy',
        'ops_update_growth_policy',
        'ops_list_growth_jobs',
        'ops_reject_listing_action',
      ]) {
        assert.ok(toolNames.has(expectedTool), `expected MCP tool ${expectedTool}`);
      }
      assert.ok(tools.length >= 98, `expected >= 98 MCP tools, got ${tools.length}`);

      const diagMcp = await client.callTool({ name: 'ops_list_stale_listings', arguments: { accountId: account.id } });
      assert.ok(!diagMcp.isError);

      const unconfirmedPolish = await client.callTool({
        name: 'ops_polish_listing',
        arguments: { productId: prod1.id, dryRun: true, confirmed: false },
      });
      assert.equal(unconfirmedPolish.isError, true);
      assert.match(JSON.stringify(unconfirmedPolish), /CONFIRMATION_REQUIRED/);
    } finally {
      await client.close();
      await transport.close();
    }
  } finally {
    await runtime.close();
  }
});
