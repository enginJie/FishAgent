import type {
  AccountMarketPolicyVM,
  MarketBenchmarkVM,
  MarketDealVM,
  MarketInquireLogVM,
  MarketItemVM,
  MarketPriceSnapshotVM,
  MarketRuleTypeVM,
  MarketWatchRuleVM,
  RunRuleSummaryVM,
} from './types';

interface Transport {
  get<T>(path: string): Promise<T>;
  post?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch?<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  delete?<T>(path: string, init?: RequestInit): Promise<T>;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T | null;
  message?: string | null;
  error?: { code?: string };
}

function unwrap<T>(payload: T | ApiEnvelope<T>): T {
  if (payload && typeof payload === 'object' && 'success' in payload && 'data' in payload) {
    const envelope = payload as ApiEnvelope<T>;
    if (!envelope.success || envelope.data === null) throw new Error(envelope.message ?? envelope.error?.code ?? 'MARKET_REQUEST_FAILED');
    return envelope.data;
  }
  return payload as T;
}

export interface MarketApi {
  getAccountPolicy(accountId: string): Promise<{ policy: AccountMarketPolicyVM }>;
  updateAccountPolicy(input: { accountId: string; allowMarketScan?: boolean; clearCooldown?: boolean; proxyUrl?: string | null }): Promise<{ policy: AccountMarketPolicyVM }>;
  listRules(): Promise<{ items: MarketWatchRuleVM[] }>;
  createRule(input: {
    monitorAccountId: string;
    name: string;
    ruleType: MarketRuleTypeVM;
    queryKeyword?: string;
    targetItemId?: string;
    excludeKeywords?: string[];
    minPriceMinor?: number;
    maxPriceMinor?: number;
    discountThresholdPct?: number;
    cityFilter?: string;
    freeShippingOnly?: boolean;
    personalSellerOnly?: boolean;
    pollIntervalSeconds?: number;
    nightSlowdownEnabled?: boolean;
    aiFilterEnabled?: boolean;
    aiMinScore?: number;
    aiCustomCriteria?: string;
    actionMode?: 'notify_only' | 'notify_and_inquire';
    inquireTemplate?: string;
    inquireMaxPerDay?: number;
  }): Promise<{ rule: MarketWatchRuleVM }>;
  updateRule(input: { ruleId: string; enabled?: boolean; pollIntervalSeconds?: number; maxPriceMinor?: number | null; actionMode?: 'notify_only' | 'notify_and_inquire'; inquireTemplate?: string | null; inquireMaxPerDay?: number }): Promise<{ rule: MarketWatchRuleVM }>;
  deleteRule(ruleId: string): Promise<{ deleted: true }>;
  runRuleNow(ruleId: string): Promise<{ summary: RunRuleSummaryVM }>;
  getBenchmark(ruleId: string): Promise<{ rule: MarketWatchRuleVM; benchmarks: MarketBenchmarkVM[] }>;
  listItems(keyword?: string): Promise<{ items: MarketItemVM[] }>;
  getItemPriceHistory(itemId: string): Promise<{ item: MarketItemVM; snapshots: MarketPriceSnapshotVM[] }>;
  listDeals(ruleId?: string): Promise<{ items: MarketDealVM[] }>;
  evaluateDeal(dealId: string): Promise<{ deal: MarketDealVM }>;
  inquireDeal(input: { dealId: string; accountId?: string; message?: string }): Promise<{ deal: MarketDealVM; inquireLog: MarketInquireLogVM; conversationId?: string }>;
  listInquiries(query?: { ruleId?: string; limit?: number }): Promise<{ items: MarketInquireLogVM[] }>;
  convertDealToDraft(dealId: string, targetAccountId: string, options?: { priceMinor?: number; title?: string }): Promise<{ deal: MarketDealVM; product: { id: string; title: string; priceMinor?: number } }>;
}

export function createMarketApi(transport: Transport): MarketApi {
  return {
    async getAccountPolicy(accountId) {
      return unwrap(await transport.get(`/api/v1/accounts/${encodeURIComponent(accountId)}/market-policy`));
    },
    async updateAccountPolicy(input) {
      if (!transport.patch) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      const { accountId, ...body } = input;
      return unwrap(await transport.patch(`/api/v1/accounts/${encodeURIComponent(accountId)}/market-policy`, body));
    },
    async listRules() {
      return unwrap(await transport.get('/api/v1/market/rules'));
    },
    async createRule(input) {
      if (!transport.post) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post('/api/v1/market/rules', input));
    },
    async updateRule(input) {
      if (!transport.patch) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      const { ruleId, ...body } = input;
      return unwrap(await transport.patch(`/api/v1/market/rules/${encodeURIComponent(ruleId)}`, body));
    },
    async deleteRule(ruleId) {
      if (!transport.delete) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      return unwrap(await transport.delete(`/api/v1/market/rules/${encodeURIComponent(ruleId)}`));
    },
    async runRuleNow(ruleId) {
      if (!transport.post) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post(`/api/v1/market/rules/${encodeURIComponent(ruleId)}/run-now`, {}));
    },
    async getBenchmark(ruleId) {
      return unwrap(await transport.get(`/api/v1/market/rules/${encodeURIComponent(ruleId)}/benchmark`));
    },
    async listItems(keyword) {
      const qs = keyword?.trim() ? `?keyword=${encodeURIComponent(keyword.trim())}` : '';
      return unwrap(await transport.get(`/api/v1/market/items${qs}`));
    },
    async getItemPriceHistory(itemId) {
      return unwrap(await transport.get(`/api/v1/market/items/${encodeURIComponent(itemId)}/price-history`));
    },
    async listDeals(ruleId) {
      const qs = ruleId ? `?ruleId=${encodeURIComponent(ruleId)}` : '';
      return unwrap(await transport.get(`/api/v1/market/deals${qs}`));
    },
    async evaluateDeal(dealId) {
      if (!transport.post) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post(`/api/v1/market/deals/${encodeURIComponent(dealId)}/evaluate`, {}));
    },
    async inquireDeal(input) {
      if (!transport.post) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      const { dealId, ...body } = input;
      return unwrap(await transport.post(`/api/v1/market/deals/${encodeURIComponent(dealId)}/inquire`, body));
    },
    async listInquiries(query) {
      const params = new URLSearchParams();
      if (query?.ruleId) params.set('ruleId', query.ruleId);
      if (query?.limit) params.set('limit', String(query.limit));
      const qs = params.toString() ? `?${params.toString()}` : '';
      return unwrap(await transport.get(`/api/v1/market/inquiries${qs}`));
    },
    async convertDealToDraft(dealId, targetAccountId, options) {
      if (!transport.post) throw new Error('MARKET_MUTATION_UNAVAILABLE');
      return unwrap(await transport.post(`/api/v1/market/deals/${encodeURIComponent(dealId)}/convert-to-product-draft`, {
        targetAccountId,
        ...(options?.priceMinor !== undefined ? { priceMinor: options.priceMinor } : {}),
        ...(options?.title ? { title: options.title } : {}),
      }));
    },
  };
}

export function createMockMarketApi(): MarketApi {
  const policies = new Map<string, AccountMarketPolicyVM>();
  let rules: MarketWatchRuleVM[] = [];
  const inquiries: MarketInquireLogVM[] = [];
  return {
    async getAccountPolicy(accountId) {
      return { policy: policies.get(accountId) ?? { accountId, allowMarketScan: false, hasProxy: false } };
    },
    async updateAccountPolicy(input) {
      const current = policies.get(input.accountId) ?? { accountId: input.accountId, allowMarketScan: false, hasProxy: false };
      let hasProxy = current.hasProxy;
      let proxyMasked = current.proxyMasked;
      if (input.proxyUrl !== undefined) {
        const trimmed = input.proxyUrl?.trim() ?? '';
        if (!trimmed) {
          hasProxy = false;
          proxyMasked = undefined;
        } else {
          const parsed = new URL(trimmed);
          hasProxy = true;
          proxyMasked = parsed.username || parsed.password
            ? `${parsed.protocol}//***@${parsed.host}`
            : `${parsed.protocol}//${parsed.host}`;
        }
      }
      const next: AccountMarketPolicyVM = {
        ...current,
        allowMarketScan: input.allowMarketScan ?? current.allowMarketScan,
        marketCooldownUntil: input.clearCooldown ? undefined : current.marketCooldownUntil,
        hasProxy,
        proxyMasked,
      };
      policies.set(input.accountId, next);
      return { policy: next };
    },
    async listRules() {
      return { items: rules };
    },
    async createRule(input) {
      const now = new Date().toISOString();
      const rule: MarketWatchRuleVM = {
        id: crypto.randomUUID(),
        adminId: 'mock-admin',
        monitorAccountId: input.monitorAccountId,
        name: input.name,
        ruleType: input.ruleType,
        enabled: true,
        queryKeyword: input.queryKeyword,
        excludeKeywords: input.excludeKeywords ?? [],
        targetItemId: input.targetItemId,
        minPriceMinor: input.minPriceMinor,
        maxPriceMinor: input.maxPriceMinor,
        discountThresholdPct: input.discountThresholdPct,
        cityFilter: input.cityFilter,
        freeShippingOnly: Boolean(input.freeShippingOnly),
        personalSellerOnly: input.personalSellerOnly !== false,
        pollIntervalSeconds: input.pollIntervalSeconds ?? 420,
        nightSlowdownEnabled: input.nightSlowdownEnabled !== false,
        aiFilterEnabled: input.aiFilterEnabled !== false,
        aiMinScore: input.aiMinScore ?? 70,
        aiCustomCriteria: input.aiCustomCriteria,
        actionMode: input.actionMode ?? 'notify_only',
        inquireTemplate: input.inquireTemplate,
        inquireMaxPerDay: input.inquireMaxPerDay ?? 3,
        nextRunAt: now,
        consecutiveFailures: 0,
        createdAt: now,
        updatedAt: now,
      };
      rules = [rule, ...rules];
      return { rule };
    },
    async updateRule(input) {
      const target = rules.find((r) => r.id === input.ruleId);
      if (!target) throw new Error('规则不存在');
      const updated = { ...target, enabled: input.enabled ?? target.enabled, updatedAt: new Date().toISOString() };
      rules = rules.map((r) => (r.id === input.ruleId ? updated : r));
      return { rule: updated };
    },
    async deleteRule(ruleId) {
      rules = rules.filter((r) => r.id !== ruleId);
      return { deleted: true };
    },
    async runRuleNow(ruleId) {
      return { summary: { ruleId, status: 'succeeded', scannedCount: 0, snapshotsWritten: 0, detailsFetched: 0, dealsCreated: 0, notifiedCount: 0, nextRunAt: new Date(Date.now() + 420_000).toISOString() } };
    },
    async getBenchmark(ruleId) {
      const rule = rules.find((r) => r.id === ruleId)!;
      return { rule, benchmarks: [] };
    },
    async listItems() {
      return { items: [] };
    },
    async getItemPriceHistory() {
      throw new Error('NOT_FOUND');
    },
    async listDeals() {
      return { items: [] };
    },
    async evaluateDeal() {
      throw new Error('NOT_FOUND');
    },
    async inquireDeal(input) {
      const log: MarketInquireLogVM = {
        id: crypto.randomUUID(),
        accountId: input.accountId,
        dealEventId: input.dealId,
        externalItemId: 'mock-item-1',
        sellerRef: 'mock-seller-1',
        conversationId: crypto.randomUUID(),
        triggerSource: 'manual_ui',
        messageText: input.message ?? '你好，请问还在吗？',
        status: 'sent',
        createdAt: new Date().toISOString(),
      };
      inquiries.unshift(log);
      return {
        deal: {
          id: input.dealId,
          ruleId: rules[0]?.id ?? 'mock-rule',
          marketItemId: 'mock-item-id',
          eventKind: 'new_low_price',
          priceMinor: 280000,
          aiStatus: 'passed',
          aiRiskFlags: [],
          actionStatus: 'inquired',
          inquiredConversationId: log.conversationId,
          createdAt: log.createdAt,
        },
        inquireLog: log,
        conversationId: log.conversationId,
      };
    },
    async listInquiries() {
      return { items: inquiries };
    },
    async convertDealToDraft() {
      throw new Error('NOT_FOUND');
    },
  };
}
