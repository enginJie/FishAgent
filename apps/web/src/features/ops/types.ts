export type BuyerRiskLevelVM = 'blacklist' | 'greylist' | 'vip';
export type GoodsKindVM = 'physical' | 'virtual';

export interface BuyerRiskEntryVM {
  id: string;
  adminId: string;
  accountId?: string;
  buyerRef: string;
  buyerNickname?: string;
  riskLevel: BuyerRiskLevelVM;
  blockAutoDelivery: boolean;
  forceHandoff: boolean;
  reason: string;
  tags: string[];
  source: 'manual' | 'refund_history' | 'chat_risk' | 'mcp';
  hitCount: number;
  lastHitAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductPricingPolicyVM {
  productId: string;
  adminId: string;
  accountId: string;
  goodsKind: GoodsKindVM;
  listPriceMinor?: number;
  firstOfferFloorMinor?: number;
  hardFloorMinor?: number;
  freeShippingFloorMinor?: number;
  agingRelaxEnabled: boolean;
  agingDaysThreshold: number;
  agingExtraDiscountMinor: number;
  linkedMarketRuleId?: string;
  negotiationNotes?: string;
  productAgeDays: number;
  agingRelaxApplied: boolean;
  effectiveFirstOfferFloorMinor?: number;
  effectiveHardFloorMinor?: number;
  marketMedian7dMinor?: number;
  marketMedian30dMinor?: number;
  createdAt: string;
  updatedAt: string;
}
