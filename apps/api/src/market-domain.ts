export type MarketWatchRuleType = 'keyword_search' | 'item_watch';
export type MarketItemStatus = 'active' | 'sold_or_removed' | 'unknown';
export type MarketSnapshotChangeKind = 'initial' | 'price_drop' | 'price_rise' | 'status_change' | 'periodic';
export type MarketDealEventKind = 'new_low_price' | 'price_drop' | 'below_benchmark';
export type MarketAiEvalStatus = 'skipped' | 'passed' | 'rejected' | 'error';
export type MarketDealActionStatus = 'filtered_out' | 'notified' | 'inquired' | 'inquire_failed' | 'dismissed' | 'converted_draft';
export type MarketActionMode = 'notify_only' | 'notify_and_inquire';
export type MarketInquireTriggerSource = 'auto_l2' | 'manual_ui' | 'mcp_hermes';

export interface AccountMarketPolicy {
  accountId: string;
  allowMarketScan: boolean;
  marketCooldownUntil?: string;
  marketLastScanAt?: string;
  hasProxy: boolean;
  proxyMasked?: string;
}

export interface MarketInquireLogRecord {
  id: string;
  adminId: string;
  accountId?: string;
  ruleId?: string;
  dealEventId?: string;
  marketItemId?: string;
  externalItemId: string;
  sellerRef: string;
  conversationId?: string;
  externalConversationRef?: string;
  triggerSource: MarketInquireTriggerSource;
  messageText: string;
  status: 'sent' | 'failed';
  errorCode?: string;
  errorMessage?: string;
  createdAt: string;
}

export interface MarketWatchRuleRecord {
  id: string;
  adminId: string;
  monitorAccountId?: string;
  name: string;
  ruleType: MarketWatchRuleType;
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
  actionMode: MarketActionMode;
  inquireTemplate?: string;
  inquireMaxPerDay: number;
  nextRunAt: string;
  lastRunAt?: string;
  lastStatus?: string;
  lastError?: string;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

export interface MarketItemRecord {
  id: string;
  adminId: string;
  externalItemId: string;
  title: string;
  description?: string;
  categoryId?: string;
  imageUrls: string[];
  itemUrl: string;
  currentPriceMinor: number;
  initialPriceMinor: number;
  lowestPriceMinor: number;
  highestPriceMinor: number;
  priceChangeCount: number;
  status: MarketItemStatus;
  wantCount?: number;
  browseCount?: number;
  sellerRef?: string;
  sellerNickname?: string;
  sellerCity?: string;
  sellerCreditLabel?: string;
  sellerSoldCount?: number;
  sellerItemCount?: number;
  sellerGoodRemarkCount?: number;
  sellerBadRemarkCount?: number;
  xianyuPublishedAt?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastDetailFetchedAt?: string;
}

export interface MarketPriceSnapshotRecord {
  id: string;
  marketItemId: string;
  ruleId?: string;
  priceMinor: number;
  previousPriceMinor?: number;
  status: MarketItemStatus;
  wantCount?: number;
  browseCount?: number;
  changeKind: MarketSnapshotChangeKind;
  observedAt: string;
}

export interface MarketPriceBenchmarkRecord {
  id: string;
  adminId: string;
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

export interface MarketDealEventRecord {
  id: string;
  adminId: string;
  ruleId: string;
  ruleName?: string;
  marketItemId: string;
  item?: MarketItemRecord;
  eventKind: MarketDealEventKind;
  priceMinor: number;
  benchmarkMedianMinor?: number;
  discountPct?: number;
  dedupeSignature: string;
  aiStatus: MarketAiEvalStatus;
  aiScore?: number;
  aiRealPriceMinor?: number;
  aiCondition?: string;
  aiRiskFlags: string[];
  aiSummary?: string;
  actionStatus: MarketDealActionStatus;
  inquiredConversationId?: string;
  convertedProductId?: string;
  createdAt: string;
}

export interface MarketSearchCandidate {
  externalItemId: string;
  title: string;
  priceMinor: number;
  imageUrls: string[];
  itemUrl: string;
  city?: string;
  freeShipping?: boolean;
  wantCount?: number;
  sellerRef?: string;
  sellerNickname?: string;
  sellerCreditLabel?: string;
  sellerTagText?: string;
  xianyuPublishedAt?: string;
}

export interface MarketDealAiAssessment {
  isGenuineDeal: boolean;
  realPriceMinor?: number;
  conditionGrade?: string;
  isAccessoryOrBoxOnly: boolean;
  isDepositOrPlaceholder: boolean;
  hasDefectOrRepair: boolean;
  riskFlags: string[];
  score: number;
  summary: string;
}

export const MARKET_MIN_POLL_INTERVAL_SECONDS = 180;
export const MARKET_DEFAULT_POLL_INTERVAL_SECONDS = 420;
export const MARKET_MAX_DETAIL_FETCHES_PER_RUN = 5;
export const MARKET_DEFAULT_INQUIRE_TEMPLATE = '你好，请问这件还在吗？成色和描述一致、无拆修无暗病的话我可以直接拍';
export const MARKET_INQUIRE_SELLER_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const MARKET_INQUIRE_DAILY_ACCOUNT_MAX = 20;
