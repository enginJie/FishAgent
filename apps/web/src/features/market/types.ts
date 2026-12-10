export type MarketRuleTypeVM = 'keyword_search' | 'item_watch';
export type MarketItemStatusVM = 'active' | 'sold_or_removed' | 'unknown';

export interface AccountMarketPolicyVM {
  accountId: string;
  allowMarketScan: boolean;
  marketCooldownUntil?: string;
  marketLastScanAt?: string;
}

export interface MarketWatchRuleVM {
  id: string;
  adminId: string;
  monitorAccountId?: string;
  name: string;
  ruleType: MarketRuleTypeVM;
  enabled: boolean;
  queryKeyword?: string;
  excludeKeywords: string[];
  targetItemId?: string;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  discountThresholdPct?: number;
  cityFilter?: string;
  freeShippingOnly: boolean;
  personalSellerOnly: boolean;
  pollIntervalSeconds: number;
  nightSlowdownEnabled: boolean;
  aiFilterEnabled: boolean;
  aiMinScore: number;
  aiCustomCriteria?: string;
  actionMode: 'notify_only' | 'notify_and_inquire';
  nextRunAt: string;
  lastRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

export interface MarketItemVM {
  id: string;
  adminId: string;
  externalItemId: string;
  title: string;
  description?: string;
  imageUrls: string[];
  itemUrl: string;
  currentPriceMinor: number;
  initialPriceMinor: number;
  lowestPriceMinor: number;
  highestPriceMinor: number;
  priceChangeCount: number;
  status: MarketItemStatusVM;
  wantCount?: number;
  browseCount?: number;
  sellerNickname?: string;
  sellerCity?: string;
  sellerCreditLabel?: string;
  sellerItemCount?: number;
  sellerSoldCount?: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface MarketPriceSnapshotVM {
  id: string;
  marketItemId: string;
  ruleId?: string;
  priceMinor: number;
  previousPriceMinor?: number;
  status: MarketItemStatusVM;
  wantCount?: number;
  changeKind: 'initial' | 'price_drop' | 'price_rise' | 'status_change' | 'periodic';
  observedAt: string;
}

export interface MarketBenchmarkVM {
  id: string;
  ruleId: string;
  windowDays: 7 | 30;
  sampleCount: number;
  activeMedianMinor?: number;
  activeP25Minor?: number;
  activeP10Minor?: number;
  soldMedianMinor?: number;
  minObservedMinor?: number;
  maxObservedMinor?: number;
  computedAt: string;
}

export interface MarketDealVM {
  id: string;
  ruleId: string;
  ruleName?: string;
  marketItemId: string;
  item?: MarketItemVM;
  eventKind: 'new_low_price' | 'price_drop' | 'below_benchmark';
  priceMinor: number;
  benchmarkMedianMinor?: number;
  discountPct?: number;
  aiStatus: 'skipped' | 'passed' | 'rejected' | 'error';
  aiScore?: number;
  aiRealPriceMinor?: number;
  aiCondition?: string;
  aiRiskFlags: string[];
  aiSummary?: string;
  actionStatus: 'filtered_out' | 'notified' | 'inquired' | 'inquire_failed' | 'dismissed' | 'converted_draft';
  convertedProductId?: string;
  createdAt: string;
}

export interface RunRuleSummaryVM {
  ruleId: string;
  status: 'succeeded' | 'risk_cooldown' | 'skipped_cooldown' | 'failed';
  scannedCount: number;
  snapshotsWritten: number;
  detailsFetched: number;
  dealsCreated: number;
  notifiedCount: number;
  error?: string;
  nextRunAt: string;
}
