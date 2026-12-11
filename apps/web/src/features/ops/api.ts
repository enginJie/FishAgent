import type {
  BuyerRiskEntryVM,
  BuyerRiskLevelVM,
  CouponStockStatusVM,
  DigestCadenceVM,
  DigestRunVM,
  DigestScheduleVM,
  GoodsKindVM,
  InventoryAgingVM,
  LedgerSettingsVM,
  ListingActionJobVM,
  ListingDiagnosticVM,
  ListingExecutionModeVM,
  ListingGrowthPolicyVM,
  OpsBusinessSummaryVM,
  OrderLedgerEntryVM,
  ProductPricingPolicyVM,
  ProfitSummaryVM,
} from './types';

interface Transport {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  put<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  patch<T>(path: string, body?: unknown, init?: RequestInit): Promise<T>;
  delete<T>(path: string, init?: RequestInit): Promise<T>;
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
    if (!envelope.success || envelope.data === null) {
      throw new Error(envelope.message ?? envelope.error?.code ?? 'OPS_REQUEST_FAILED');
    }
    return envelope.data;
  }
  return payload as T;
}

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export interface OpsApi {
  listBuyerRisk(filter?: { accountId?: string; riskLevel?: BuyerRiskLevelVM; q?: string; limit?: number }): Promise<{ items: BuyerRiskEntryVM[] }>;
  upsertBuyerRisk(input: {
    accountId?: string;
    buyerRef: string;
    buyerNickname?: string;
    riskLevel: BuyerRiskLevelVM;
    blockAutoDelivery?: boolean;
    forceHandoff?: boolean;
    reason: string;
    tags?: string[];
  }): Promise<{ entry: BuyerRiskEntryVM }>;
  updateBuyerRisk(entryId: string, patch: {
    buyerNickname?: string | null;
    riskLevel?: BuyerRiskLevelVM;
    blockAutoDelivery?: boolean;
    forceHandoff?: boolean;
    reason?: string;
    tags?: string[];
  }): Promise<{ entry: BuyerRiskEntryVM }>;
  deleteBuyerRisk(entryId: string): Promise<{ deleted: true; id: string }>;
  getProductPricingPolicy(productId: string): Promise<{ policy: ProductPricingPolicyVM }>;
  saveProductPricingPolicy(productId: string, input: {
    goodsKind?: GoodsKindVM;
    firstOfferFloorMinor?: number | null;
    hardFloorMinor?: number | null;
    freeShippingFloorMinor?: number | null;
    agingRelaxEnabled?: boolean;
    agingDaysThreshold?: number;
    agingExtraDiscountMinor?: number;
    linkedMarketRuleId?: string | null;
    negotiationNotes?: string | null;
  }): Promise<{ policy: ProductPricingPolicyVM }>;
  listDigestSchedules(): Promise<{ items: DigestScheduleVM[] }>;
  createDigestSchedule(input: {
    name: string;
    cadence: DigestCadenceVM;
    sendHour: number;
    sendMinute: number;
    weekday?: number;
    timezone?: string;
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
    enabled?: boolean;
  }): Promise<{ schedule: DigestScheduleVM }>;
  updateDigestSchedule(id: string, patch: Partial<{ name: string; enabled: boolean; cadence: DigestCadenceVM; sendHour: number; sendMinute: number }>): Promise<{ schedule: DigestScheduleVM }>;
  deleteDigestSchedule(id: string): Promise<{ deleted: true; id: string }>;
  previewDigest(input?: { windowHours?: number }): Promise<{ summary: OpsBusinessSummaryVM; markdownBody: string }>;
  sendDigestNow(input?: { scheduleId?: string; windowHours?: number }): Promise<{ run: DigestRunVM }>;
  listDigestRuns(limit?: number): Promise<{ items: DigestRunVM[] }>;
  listStockAlerts(accountId?: string): Promise<{ items: CouponStockStatusVM[] }>;
  checkStockAlerts(accountId?: string): Promise<{ checked: number; alerted: number; lowStockBatches: CouponStockStatusVM[] }>;
  saveCouponStockAlertRule(batchId: string, input: { enabled?: boolean; lowStockThreshold?: number; lowDaysThreshold?: number; cooldownHours?: number }): Promise<{ rule: unknown }>;
  getLedgerSettings(): Promise<{ settings: LedgerSettingsVM }>;
  updateLedgerSettings(input: { platformFeeBps?: number; defaultPhysicalShippingMinor?: number }): Promise<{ settings: LedgerSettingsVM }>;
  getProfitSummary(filter?: { accountId?: string; goodsKind?: GoodsKindVM; from?: string; to?: string }): Promise<{ summary: ProfitSummaryVM }>;
  listOrderLedger(filter?: { accountId?: string; goodsKind?: GoodsKindVM; from?: string; to?: string; limit?: number }): Promise<{ items: OrderLedgerEntryVM[] }>;
  patchOrderLedger(orderId: string, patch: { goodsKind?: GoodsKindVM; refundMinor?: number; itemCostMinor?: number; shippingCostMinor?: number; extraCostMinor?: number; platformFeeMinor?: number; note?: string | null }): Promise<{ entry: OrderLedgerEntryVM }>;
  getInventoryAging(accountId?: string): Promise<{ aging: InventoryAgingVM }>;
  saveProductCostProfile(productId: string, input: { purchaseCostMinor?: number | null; refurbishCostMinor?: number; defaultShippingCostMinor?: number | null; quantityOnHand?: number; sourceNote?: string | null }): Promise<{ profile: unknown }>;
  saveCouponBatchCost(batchId: string, input: { unitCostMinor: number; supplierNote?: string | null }): Promise<{ cost: unknown }>;
  getGrowthPolicy(accountId: string): Promise<{ policy: ListingGrowthPolicyVM }>;
  saveGrowthPolicy(accountId: string, input: Partial<{
    allowPolish: boolean;
    allowPriceStepDown: boolean;
    executionMode: ListingExecutionModeVM;
    polishWindowStart: string;
    polishWindowEnd: string;
    maxPolishPerDay: number;
    maxRepricePerDay: number;
    minActionGapSeconds: number;
    staleDaysThreshold: number;
    stepDownPct: number;
    stepDownCooldownHours: number;
    clearCooldown: boolean;
  }>): Promise<{ policy: ListingGrowthPolicyVM }>;
  getGrowthDiagnostics(accountId?: string): Promise<{ items: ListingDiagnosticVM[]; jobsCreated: number }>;
  scanGrowthDiagnostics(accountId?: string): Promise<{ items: ListingDiagnosticVM[]; jobsCreated: number }>;
  listGrowthJobs(accountId?: string): Promise<{ items: ListingActionJobVM[] }>;
  approveGrowthJob(jobId: string): Promise<{ job: ListingActionJobVM }>;
  rejectGrowthJob(jobId: string): Promise<{ job: ListingActionJobVM }>;
  polishProductNow(productId: string, dryRun?: boolean): Promise<{ job: ListingActionJobVM }>;
}

export function createOpsApi(transport: Transport): OpsApi {
  return {
    async listBuyerRisk(filter = {}) {
      return unwrap(await transport.get(`/api/v1/ops/buyer-risk${qs(filter)}`));
    },
    async upsertBuyerRisk(input) {
      return unwrap(await transport.post('/api/v1/ops/buyer-risk', input));
    },
    async updateBuyerRisk(entryId, patch) {
      return unwrap(await transport.patch(`/api/v1/ops/buyer-risk/${encodeURIComponent(entryId)}`, patch));
    },
    async deleteBuyerRisk(entryId) {
      return unwrap(await transport.delete(`/api/v1/ops/buyer-risk/${encodeURIComponent(entryId)}`));
    },
    async getProductPricingPolicy(productId) {
      return unwrap(await transport.get(`/api/v1/products/${encodeURIComponent(productId)}/pricing-policy`));
    },
    async saveProductPricingPolicy(productId, input) {
      return unwrap(await transport.put(`/api/v1/products/${encodeURIComponent(productId)}/pricing-policy`, input));
    },
    async listDigestSchedules() {
      return unwrap(await transport.get('/api/v1/ops/digests/schedules'));
    },
    async createDigestSchedule(input) {
      return unwrap(await transport.post('/api/v1/ops/digests/schedules', input));
    },
    async updateDigestSchedule(id, patch) {
      return unwrap(await transport.patch(`/api/v1/ops/digests/schedules/${encodeURIComponent(id)}`, patch));
    },
    async deleteDigestSchedule(id) {
      return unwrap(await transport.delete(`/api/v1/ops/digests/schedules/${encodeURIComponent(id)}`));
    },
    async previewDigest(input = {}) {
      return unwrap(await transport.post('/api/v1/ops/digests/preview', input));
    },
    async sendDigestNow(input = {}) {
      if (input.scheduleId) {
        return unwrap(await transport.post(`/api/v1/ops/digests/schedules/${encodeURIComponent(input.scheduleId)}/send-now`, {}));
      }
      return unwrap(await transport.post('/api/v1/ops/digests/send-now', { windowHours: input.windowHours }));
    },
    async listDigestRuns(limit = 15) {
      return unwrap(await transport.get(`/api/v1/ops/digests/runs${qs({ limit })}`));
    },
    async listStockAlerts(accountId) {
      return unwrap(await transport.get(`/api/v1/ops/stock-alerts${qs({ accountId })}`));
    },
    async checkStockAlerts(accountId) {
      return unwrap(await transport.post('/api/v1/ops/stock-alerts/check', { accountId }));
    },
    async saveCouponStockAlertRule(batchId, input) {
      return unwrap(await transport.put(`/api/v1/coupons/batches/${encodeURIComponent(batchId)}/stock-alert`, input));
    },
    async getLedgerSettings() {
      return unwrap(await transport.get('/api/v1/ops/ledger/settings'));
    },
    async updateLedgerSettings(input) {
      return unwrap(await transport.put('/api/v1/ops/ledger/settings', input));
    },
    async getProfitSummary(filter = {}) {
      return unwrap(await transport.get(`/api/v1/ops/ledger/summary${qs(filter)}`));
    },
    async listOrderLedger(filter = {}) {
      return unwrap(await transport.get(`/api/v1/ops/ledger/orders${qs(filter)}`));
    },
    async patchOrderLedger(orderId, patch) {
      return unwrap(await transport.patch(`/api/v1/ops/ledger/orders/${encodeURIComponent(orderId)}`, patch));
    },
    async getInventoryAging(accountId) {
      return unwrap(await transport.get(`/api/v1/ops/ledger/inventory-aging${qs({ accountId })}`));
    },
    async saveProductCostProfile(productId, input) {
      return unwrap(await transport.put(`/api/v1/products/${encodeURIComponent(productId)}/cost-profile`, input));
    },
    async saveCouponBatchCost(batchId, input) {
      return unwrap(await transport.put(`/api/v1/coupons/batches/${encodeURIComponent(batchId)}/cost`, input));
    },
    async getGrowthPolicy(accountId) {
      return unwrap(await transport.get(`/api/v1/ops/growth/accounts/${encodeURIComponent(accountId)}/policy`));
    },
    async saveGrowthPolicy(accountId, input) {
      return unwrap(await transport.put(`/api/v1/ops/growth/accounts/${encodeURIComponent(accountId)}/policy`, input));
    },
    async getGrowthDiagnostics(accountId) {
      return unwrap(await transport.get(`/api/v1/ops/growth/diagnostics${qs({ accountId })}`));
    },
    async scanGrowthDiagnostics(accountId) {
      return unwrap(await transport.post('/api/v1/ops/growth/diagnostics/scan', { accountId }));
    },
    async listGrowthJobs(accountId) {
      return unwrap(await transport.get(`/api/v1/ops/growth/jobs${qs({ accountId })}`));
    },
    async approveGrowthJob(jobId) {
      return unwrap(await transport.post(`/api/v1/ops/growth/jobs/${encodeURIComponent(jobId)}/approve`, {}));
    },
    async rejectGrowthJob(jobId) {
      return unwrap(await transport.post(`/api/v1/ops/growth/jobs/${encodeURIComponent(jobId)}/reject`, {}));
    },
    async polishProductNow(productId, dryRun = false) {
      return unwrap(await transport.post(`/api/v1/ops/growth/products/${encodeURIComponent(productId)}/polish-now`, { dryRun }));
    },
  };
}
