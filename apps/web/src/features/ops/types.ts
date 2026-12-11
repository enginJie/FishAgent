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

export type DigestCadenceVM = 'daily' | 'weekly';

export interface DigestScheduleVM {
  id: string;
  adminId: string;
  name: string;
  enabled: boolean;
  cadence: DigestCadenceVM;
  sendHour: number;
  sendMinute: number;
  weekday?: number;
  timezone: string;
  accountIds?: string[];
  staleDaysThreshold: number;
  lowStockThreshold: number;
  lastSentAt?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CouponStockStatusVM {
  batchId: string;
  accountId: string;
  accountName: string;
  label: string;
  status: string;
  availableCount: number;
  totalCount: number;
  consumedLast7d: number;
  dailyBurnRate: number;
  estimatedDaysLeft?: number;
  lowStockThreshold: number;
  lowDaysThreshold: number;
  alertEnabled: boolean;
  isLowStock: boolean;
  alertReason?: string;
  lastAlertedAt?: string;
}

export interface OpsBusinessSummaryVM {
  windowStart: string;
  windowEnd: string;
  windowHours: number;
  accountCount: number;
  orders: {
    totalCount: number;
    paidCount: number;
    refundCount: number;
    paidRevenueMinor: number;
    physicalCount: number;
    physicalRevenueMinor: number;
    virtualCount: number;
    virtualRevenueMinor: number;
  };
  customerService: {
    pendingHandoffConversations: number;
    buyerRiskEntryCount: number;
    buyerRiskTotalHits: number;
  };
  lowStockBatches: CouponStockStatusVM[];
  stalePhysicalProducts: Array<{
    productId: string;
    accountId: string;
    accountName: string;
    title: string;
    priceMinor?: number;
    ageDays: number;
  }>;
  market: {
    activeRules: number;
    dealsInWindow: number;
    topDeals: Array<{ dealId: string; title: string; priceMinor: number; discountPct?: number; aiScore?: number }>;
  };
}

export interface DigestRunVM {
  id: string;
  scheduleId?: string;
  windowStart: string;
  windowEnd: string;
  summary: OpsBusinessSummaryVM;
  markdownBody: string;
  deliveryCount: number;
  createdAt: string;
}

export interface LedgerSettingsVM {
  adminId: string;
  platformFeeBps: number;
  defaultPhysicalShippingMinor: number;
  updatedAt: string;
}

export interface OrderLedgerEntryVM {
  orderId: string;
  accountId: string;
  orderNo: string;
  goodsKind: GoodsKindVM;
  grossRevenueMinor: number;
  refundMinor: number;
  itemCostMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  platformFeeMinor: number;
  netProfitMinor: number;
  costConfidence: 'exact' | 'estimated' | 'missing';
  manualOverride: boolean;
  note?: string;
  orderCreatedAt: string;
  updatedAt: string;
}

export interface ProfitBreakdownTotalsVM {
  orderCount: number;
  grossRevenueMinor: number;
  refundMinor: number;
  effectiveRevenueMinor: number;
  itemCostMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  platformFeeMinor: number;
  totalCostMinor: number;
  netProfitMinor: number;
  missingCostOrderCount: number;
  marginPct?: number;
  roiPct?: number;
}

export interface ProfitSummaryVM {
  from?: string;
  to?: string;
  totals: ProfitBreakdownTotalsVM;
  byGoodsKind: {
    physical: ProfitBreakdownTotalsVM;
    virtual: ProfitBreakdownTotalsVM;
  };
  byAccount: Array<ProfitBreakdownTotalsVM & { accountId: string; accountName: string }>;
}

export interface InventoryAgingVM {
  physical: {
    skuCount: number;
    totalUnits: number;
    totalCapitalMinor: number;
    averageAgeDays: number;
    buckets: { d0_7: number; d8_14: number; d15_30: number; d30_plus: number };
    items: Array<{
      productId: string;
      accountId: string;
      accountName: string;
      title: string;
      listPriceMinor?: number;
      unitCostMinor?: number;
      quantityOnHand: number;
      capitalMinor: number;
      ageDays: number;
      sourceNote?: string;
    }>;
  };
  virtual: {
    batchCount: number;
    totalAvailableCards: number;
    totalCapitalMinor: number;
    items: Array<{
      batchId: string;
      accountId: string;
      accountName: string;
      label: string;
      availableCount: number;
      unitCostMinor: number;
      capitalMinor: number;
      supplierNote?: string;
    }>;
  };
}

export type ListingExecutionModeVM = 'dry_run' | 'approval_required' | 'auto';

export interface ListingGrowthPolicyVM {
  accountId: string;
  adminId: string;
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
  cooldownUntil?: string;
  updatedAt: string;
}

export interface ListingDiagnosticVM {
  productId: string;
  accountId: string;
  externalProductRef?: string;
  title: string;
  goodsKind: GoodsKindVM;
  currentPriceMinor?: number;
  hardFloorMinor?: number;
  marketMedian7dMinor?: number;
  overMarketPct?: number;
  ageDays: number;
  wantDelta7d?: number;
  isStale: boolean;
  isOverpriced: boolean;
  suggestedTargetPriceMinor?: number;
  blockedByHardFloor: boolean;
  diagnosisSummary: string;
  itemUrl?: string;
}

export interface ListingActionJobVM {
  id: string;
  accountId: string;
  productId: string;
  actionKind: 'polish' | 'price_step_down';
  status: 'suggested' | 'approved' | 'executing' | 'executed' | 'dry_run' | 'rejected' | 'failed' | 'skipped';
  beforePriceMinor?: number;
  targetPriceMinor?: number;
  hardFloorMinor?: number;
  marketMedianMinor?: number;
  reason: string;
  errorCode?: string;
  errorMessage?: string;
  approvedAt?: string;
  executedAt?: string;
  createdAt: string;
}
