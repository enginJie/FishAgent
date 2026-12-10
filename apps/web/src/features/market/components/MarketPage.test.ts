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

  it('MarketPage enforces low-frequency safe defaults, explicit multi-account selection, cooldown banner, and draft conversion', () => {
    expect(marketPageSource).toContain("useState('420')");
    expect(marketPageSource).toContain('min={180}');
    expect(marketPageSource).toContain('market-cooldown-banner');
    expect(marketPageSource).toContain('handleConvertDraft');
    expect(marketPageSource).toContain('请先选择巡检账号');
    expect(chartSource).toContain('data-price-history-chart');
    expect(chartSource).toContain('market-chart-svg');
  });

  it('mock MarketApi supports policy toggle, watch rule CRUD, benchmark query, and price history lookup', async () => {
    const api = createMockMarketApi();
    const policy = await api.updateAccountPolicy({ accountId: 'acc-1', allowMarketScan: true });
    expect(policy.policy.allowMarketScan).toBe(true);

    const created = await api.createRule({
      monitorAccountId: 'acc-1',
      name: 'Mac mini M4 低频监控',
      ruleType: 'keyword_search',
      queryKeyword: 'Mac mini M4',
      maxPriceMinor: 320000,
      pollIntervalSeconds: 420,
    });
    expect(created.rule.pollIntervalSeconds).toBe(420);
    expect((await api.listRules()).items).toHaveLength(1);

    const runSummary = await api.runRuleNow(created.rule.id);
    expect(runSummary.summary.status).toBe('succeeded');

    const bm = await api.getBenchmark(created.rule.id);
    expect(bm.rule.id).toBe(created.rule.id);
    expect(Array.isArray(bm.benchmarks)).toBe(true);

    await api.deleteRule(created.rule.id);
    expect((await api.listRules()).items).toHaveLength(0);
  });
});
