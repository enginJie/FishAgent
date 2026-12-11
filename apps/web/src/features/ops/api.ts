import type { BuyerRiskEntryVM, BuyerRiskLevelVM, GoodsKindVM, ProductPricingPolicyVM } from './types';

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
  };
}
