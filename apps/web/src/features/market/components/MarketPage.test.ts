import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMockMarketApi } from '../api';

const navigationSource = readFileSync(fileURLToPath(new URL('../../../app/navigation.ts', import.meta.url)), 'utf8');
const appSource = readFileSync(fileURLToPath(new URL('../../../app/App.tsx', import.meta.url)), 'utf8');
const marketPageSource = readFileSync(fileURLToPath(new URL('./MarketPage.tsx', import.meta.url)), 'utf8');
const chartSource = readFileSync(fileURLToPath(new URL('./PriceHistoryChart.tsx', import.meta.url)), 'utf8');

describe('VS-3 Market Intelligence & Price History UI', () => {
  it('wires /market route into navigation and App shell', () => {
    expect(navigationSource).toContain("key: 'market'");
    expect(navigationSource).toContain("icon: 'radar'");
    expect(appSource).toContain("case 'market':");
    expect(appSource).toContain('MarketPage');
  });

  it('MarketPage enforces low-frequency safe defaults, explicit multi-account selection, cooldown banner, proxy panel, L2 inquire safety notice, and resale pricing draft drawer', () => {
    expect(marketPageSource).toContain("useState('420')");
    expect(marketPageSource).toContain('min={180}');
    expect(marketPageSource).toContain('market-cooldown-banner');
    expect(marketPageSource).toContain('data-market-proxy-panel');
    expect(marketPageSource).toContain('notify_and_inquire');
    expect(marketPageSource).toContain('trade_role=buyer');
    expect(marketPageSource).toContain('data-market-inquire-drawer');
    expect(marketPageSource).toContain('data-market-draft-drawer');
    expect(marketPageSource).toContain('data-market-inquiries-card');
    expect(marketPageSource).toContain('handleConvertDraft');
    expect(marketPageSource).toContain('请先选择巡检账号');
    expect(chartSource).toContain('data-price-history-chart');
    expect(chartSource).toContain('market-chart-svg');
  });

  it('mock MarketApi supports policy + masked proxy toggle, watch rule CRUD, buyer inquire logs, and benchmark query', async () => {
    const api = createMockMarketApi();
    const policy = await api.updateAccountPolicy({
      accountId: 'acc-1',
      allowMarketScan: true,
      proxyUrl: 'http://user:secretPass@203.0.113.8:8080',
    });
    expect(policy.policy.allowMarketScan).toBe(true);
    expect(policy.policy.hasProxy).toBe(true);
    expect(policy.policy.proxyMasked).toBe('http://***@203.0.113.8:8080');
    expect(policy.policy.proxyMasked).not.toContain('secretPass');

    const cleared = await api.updateAccountPolicy({ accountId: 'acc-1', proxyUrl: null });
    expect(cleared.policy.hasProxy).toBe(false);

    const created = await api.createRule({
      monitorAccountId: 'acc-1',
      name: 'Mac mini M4 低频监控',
      ruleType: 'keyword_search',
      queryKeyword: 'Mac mini M4',
      maxPriceMinor: 320000,
      pollIntervalSeconds: 420,
      actionMode: 'notify_and_inquire',
      inquireMaxPerDay: 2,
    });
    expect(created.rule.pollIntervalSeconds).toBe(420);
    expect(created.rule.actionMode).toBe('notify_and_inquire');
    expect((await api.listRules()).items).toHaveLength(1);

    const runSummary = await api.runRuleNow(created.rule.id);
    expect(runSummary.summary.status).toBe('succeeded');

    const inquired = await api.inquireDeal({ dealId: 'deal-1', accountId: 'acc-1', message: '你好，请问还在吗？' });
    expect(inquired.deal.actionStatus).toBe('inquired');
    expect((await api.listInquiries()).items).toHaveLength(1);

    const bm = await api.getBenchmark(created.rule.id);
    expect(bm.rule.id).toBe(created.rule.id);
    expect(Array.isArray(bm.benchmarks)).toBe(true);

    await api.deleteRule(created.rule.id);
    expect((await api.listRules()).items).toHaveLength(0);
  });
});
