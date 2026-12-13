import type { ApiKeyScope } from './api-key-domain.js';
import type { DashboardRange } from './dashboard.js';
import type {
  AutoReplyAgentConfigPatch,
  CouponBatchMetadata,
  CouponBatchStatus,
  OrderDeliveryType,
} from './domain.js';
import type { NotificationQuietHours } from './notification-domain.js';
import type { ListingActionJobStatus, ListingActionKind } from './ops-growth-domain.js';
import type { JsonPublishImageInput } from './product-publish-images.js';
import type {
  ProductPostageMode,
  ProductPublishLocationInput,
  ProductPublishSpecOverride,
} from './product-publish.js';
import { ServiceError } from './services.js';

export interface McpToolCallMeta {
  toolName: string;
  requiredScope: ApiKeyScope;
}

export interface ProductAutomationConfigPatchInput {
  paidAutoDelivery?: {
    enabled?: boolean;
    couponBatchIds?: string[];
    autoConfirm?: boolean;
    maxAttempts?: number;
    retryBackoffSeconds?: number;
  };
  unpaidAutoReprice?: {
    enabled?: boolean;
    mode?: 'fixed';
    targetPriceYuan?: number;
    targetPriceMinor?: number;
    message?: string;
    maxAttempts?: number;
    retryBackoffSeconds?: number;
  };
  reviewGift?: {
    enabled?: boolean;
    couponBatchIds?: string[];
    maxAttempts?: number;
    retryBackoffSeconds?: number;
  };
  reviewReminder?: {
    enabled?: boolean;
    firstDelayMinutes?: number;
    repeatIntervalMinutes?: number;
    maxReminders?: number;
    message?: string;
  };
}

export interface FishAgentMcpBackend {
  // Notifications
  listNotificationChannels(): Promise<unknown>;
  updateNotificationChannel(input: {
    channelId: string;
    name?: string;
    enabled?: boolean;
    config?: Record<string, unknown>;
    eventTypes?: string[];
    accountIds?: string[] | null;
    quietHours?: NotificationQuietHours | null;
  }): Promise<unknown>;
  pollNotificationInbox(input: { channelId?: string; limit?: number }): Promise<unknown>;
  ackNotificationInbox(input: { deliveryIds: string[] }): Promise<unknown>;
  listNotificationDeliveries(input: { channelId?: string; eventType?: string; status?: string; limit?: number }): Promise<unknown>;
  testNotificationChannel(input: { channelId: string }): Promise<unknown>;

  // Accounts & Health
  listAccounts(input: { search?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  getAccount(input: { accountId: string }): Promise<unknown>;
  verifyAccountConnection(input: { accountId: string }): Promise<unknown>;
  listRiskNotifications(): Promise<unknown>;
  markRiskNotificationRead(input: { notificationId: string }): Promise<unknown>;
  getAccountMarketPolicy(input: { accountId: string }): Promise<unknown>;
  updateAccountMarketPolicy(input: { accountId: string; allowMarketScan?: boolean; clearCooldown?: boolean }): Promise<unknown>;

  // Analytics & Observability
  getDashboard(input: { accountId: string; range?: DashboardRange; from?: string; to?: string }): Promise<unknown>;
  getAgentDynamics(input: { accountId?: string; from?: string; to?: string }): Promise<unknown>;

  // Products
  listProducts(input: { accountId?: string; keyword?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  getProduct(input: { productId: string }): Promise<unknown>;
  getProductXianyuDetail(input: { productId: string }): Promise<unknown>;
  refreshProductXianyuDetail(input: { productId: string }): Promise<unknown>;
  syncProducts(input: { accountId: string; pageSize?: number; maxPages?: number }): Promise<unknown>;
  createProductDraft(input: {
    accountId: string;
    title: string;
    description?: string;
    categoryCode?: string;
    priceYuan?: number;
    defaultReplyTemplate?: string;
    knowledgeBase?: string;
  }): Promise<unknown>;
  updateProduct(input: {
    productId: string;
    expectedVersion: number;
    title?: string;
    description?: string | null;
    categoryCode?: string | null;
    priceYuan?: number | null;
    defaultReplyTemplate?: string | null;
    knowledgeBase?: string | null;
  }): Promise<unknown>;
  deleteProductDraft(input: { productId: string }): Promise<unknown>;
  getProductRemoteEditDetail(input: { productId: string }): Promise<unknown>;
  downshelfProduct(input: { productId: string; reason?: string }): Promise<unknown>;
  editRemoteProduct(input: {
    productId: string;
    title?: string;
    description?: string;
    priceYuan?: number;
    originalPriceYuan?: number;
    postageMode?: 'free' | 'fixed' | 'buyer_pays_on_delivery';
    postageYuan?: number;
    allowBelowHardFloor?: boolean;
  }): Promise<unknown>;
  reshelfProduct(input: {
    productId: string;
    title?: string;
    description?: string;
    priceYuan?: number;
    originalPriceYuan?: number;
    postageMode?: 'free' | 'fixed' | 'buyer_pays_on_delivery';
    postageYuan?: number;
    allowBelowHardFloor?: boolean;
  }): Promise<unknown>;
  deleteRemoteProduct(input: { productId: string; reason?: string }): Promise<unknown>;
  optimizeProductDescription(input: { accountId: string; title: string; description: string }): Promise<unknown>;
  previewProductPublish(input: {
    accountId: string;
    title: string;
    description: string;
    images: JsonPublishImageInput[];
  }): Promise<unknown>;
  publishProduct(input: {
    accountId: string;
    title: string;
    description: string;
    categoryCode?: string;
    priceYuan: number;
    originalPriceYuan?: number;
    postageMode: ProductPostageMode;
    postageYuan?: number;
    location?: string | ProductPublishLocationInput;
    specOverrides?: ProductPublishSpecOverride[];
    images: JsonPublishImageInput[];
  }): Promise<unknown>;
  getProductAutomation(input: { productId: string }): Promise<unknown>;
  updateProductAutomation(input: {
    productId: string;
    expectedVersion: number;
    config: ProductAutomationConfigPatchInput;
  }): Promise<unknown>;
  batchUpdateProductAutomation(input: {
    productIds: string[];
    expectedConfigVersions: Record<string, number>;
    config: ProductAutomationConfigPatchInput;
  }): Promise<unknown>;
  generateProductKnowledgeBase(input: { productId: string; expectedVersion: number }): Promise<unknown>;
  optimizeProductKnowledgeBase(input: { productId: string; expectedVersion: number }): Promise<unknown>;
  opsGetProductCost(input: { productId: string }): Promise<unknown>;
  opsSetProductCost(input: {
    productId: string;
    purchaseCostYuan?: number | null;
    refurbishCostYuan?: number;
    defaultShippingCostYuan?: number | null;
    quantityOnHand?: number;
    acquiredAt?: string | null;
    sourceNote?: string | null;
  }): Promise<unknown>;

  // Coupons
  listCoupons(input: { accountId?: string; keyword?: string; status?: string; page?: number; pageSize?: number }): Promise<unknown>;
  getCouponBatch(input: { batchId: string }): Promise<unknown>;
  createCouponBatch(input: {
    accountId: string;
    label?: string;
    purpose: 'text' | 'data' | 'api' | 'image';
    metadata?: CouponBatchMetadata;
  }): Promise<unknown>;
  updateCouponBatch(input: {
    batchId: string;
    label?: string;
    purpose?: 'text' | 'data' | 'api' | 'image';
    status?: CouponBatchStatus;
    metadata?: CouponBatchMetadata;
  }): Promise<unknown>;
  deleteCouponBatch(input: { batchId: string }): Promise<unknown>;
  importCouponItems(input: { batchId: string; items: string[] }): Promise<unknown>;
  bindCouponProduct(input: { batchId: string; productId: string }): Promise<unknown>;
  unbindCouponProduct(input: { batchId: string; productId: string }): Promise<unknown>;
  voidCouponBatch(input: { batchId: string }): Promise<unknown>;
  opsGetCouponBatchCost(input: { batchId: string }): Promise<unknown>;
  opsSetCouponBatchCost(input: { batchId: string; unitCostYuan: number; supplierNote?: string | null }): Promise<unknown>;
  opsGetCouponStockAlert(input: { batchId: string }): Promise<unknown>;
  opsSetCouponStockAlert(input: {
    batchId: string;
    enabled?: boolean;
    lowStockThreshold?: number;
    lowDaysThreshold?: number;
    cooldownHours?: number;
  }): Promise<unknown>;

  // Orders
  listOrders(input: { accountId?: string; keyword?: string; paymentStatus?: string; deliveryStatus?: string; page?: number; pageSize?: number }): Promise<unknown>;
  getOrder(input: { orderNo: string; accountId?: string }): Promise<unknown>;
  refreshOrders(input: { accountId?: string; pageSize?: number; maxPages?: number }): Promise<unknown>;
  previewOrderDelivery(input: {
    accountId: string;
    orderNo: string;
    deliveryType?: OrderDeliveryType;
    couponBatchIds?: string[];
    trackingRef?: string;
  }): Promise<unknown>;
  deliverOrder(input: {
    accountId: string;
    orderNo: string;
    deliveryType?: OrderDeliveryType;
    couponBatchIds?: string[];
    trackingRef?: string;
    tradeText?: string;
    idempotencyKey?: string;
  }): Promise<unknown>;
  retryOrderDelivery(input: { accountId: string; orderNo: string; idempotencyKey?: string }): Promise<unknown>;
  cancelOrderDelivery(input: { accountId: string; orderNo: string }): Promise<unknown>;

  // Conversations & Auto-Reply
  listConversations(input: { accountId?: string; limit?: number }): Promise<unknown>;
  listConversationMessages(input: { conversationId: string; limit?: number }): Promise<unknown>;
  sendConversationMessage(input: { conversationId: string; text: string; idempotencyKey?: string }): Promise<unknown>;
  markConversationRead(input: { conversationId: string }): Promise<unknown>;
  getAutoReplySettings(input: { accountId: string }): Promise<unknown>;
  updateAutoReplySettings(input: {
    accountId: string;
    expectedVersion: number;
    patch: AutoReplyAgentConfigPatch;
  }): Promise<unknown>;

  // Workspace
  startWorkspaceRun(input: { accountId: string; sessionId?: string; instruction: string; title?: string }): Promise<unknown>;
  resolveWorkspaceConfirmation(input: { runId: string; decision: 'confirm' | 'cancel'; expectedVersion: number }): Promise<unknown>;

  // Market Intelligence
  marketSearchItems(input: { accountId: string; keyword: string; minPriceYuan?: number; maxPriceYuan?: number; excludeKeywords?: string[]; limit?: number }): Promise<unknown>;
  marketListRules(input: { enabled?: boolean }): Promise<unknown>;
  marketUpsertRule(input: { ruleId?: string; monitorAccountId?: string; name?: string; ruleType?: 'keyword_search' | 'item_watch'; queryKeyword?: string; targetItemId?: string; excludeKeywords?: string[]; minPriceYuan?: number; maxPriceYuan?: number; discountThresholdPct?: number; cityFilter?: string; freeShippingOnly?: boolean; personalSellerOnly?: boolean; pollIntervalSeconds?: number; aiFilterEnabled?: boolean; aiMinScore?: number; aiCustomCriteria?: string; actionMode?: 'notify_only' | 'notify_and_inquire'; inquireTemplate?: string; inquireMaxPerDay?: number; enabled?: boolean }): Promise<unknown>;
  marketDeleteRule(input: { ruleId: string }): Promise<unknown>;
  marketRunRuleNow(input: { ruleId: string }): Promise<unknown>;
  marketGetItemHistory(input: { itemIdOrExternalId: string; limit?: number }): Promise<unknown>;
  marketGetBenchmark(input: { ruleId: string }): Promise<unknown>;
  marketListDeals(input: { ruleId?: string; aiStatus?: string; limit?: number; since?: string }): Promise<unknown>;
  marketEvaluateItem(input: { externalItemId: string; accountId: string; customCriteria?: string }): Promise<unknown>;
  marketInquireDeal(input: { dealId: string; accountId?: string; message?: string }): Promise<unknown>;
  marketConvertDealToDraft(input: { dealId: string; targetAccountId: string; priceYuan?: number; title?: string }): Promise<unknown>;
  marketListInquiries(input: { ruleId?: string; dealEventId?: string; limit?: number }): Promise<unknown>;

  // Ops Center
  opsListBuyerRisk(input: { accountId?: string; riskLevel?: string; q?: string; limit?: number }): Promise<unknown>;
  opsUpsertBuyerRisk(input: { accountId?: string; buyerRef: string; buyerNickname?: string; riskLevel: 'blacklist' | 'greylist' | 'vip'; blockAutoDelivery?: boolean; forceHandoff?: boolean; reason: string; tags?: string[] }): Promise<unknown>;
  opsDeleteBuyerRisk(input: { entryId: string }): Promise<unknown>;
  opsGetProductPricing(input: { productId: string }): Promise<unknown>;
  opsSetProductPricing(input: { productId: string; goodsKind?: 'physical' | 'virtual'; firstOfferFloorYuan?: number | null; hardFloorYuan?: number | null; freeShippingFloorYuan?: number | null; agingRelaxEnabled?: boolean; agingDaysThreshold?: number; agingExtraDiscountYuan?: number; linkedMarketRuleId?: string | null; negotiationNotes?: string | null }): Promise<unknown>;
  opsGetBusinessSummary(input: { accountIds?: string[]; windowHours?: number; staleDaysThreshold?: number; lowStockThreshold?: number }): Promise<unknown>;
  opsSendDigestNow(input: { scheduleId?: string; windowHours?: number }): Promise<unknown>;
  opsListDigestSchedules(): Promise<unknown>;
  opsUpsertDigestSchedule(input: {
    scheduleId?: string;
    name?: string;
    enabled?: boolean;
    cadence?: 'daily' | 'weekly';
    sendHour?: number;
    sendMinute?: number;
    weekday?: number | null;
    timezone?: string;
    accountIds?: string[] | null;
    staleDaysThreshold?: number;
    lowStockThreshold?: number;
  }): Promise<unknown>;
  opsDeleteDigestSchedule(input: { scheduleId: string }): Promise<unknown>;
  opsListDigestRuns(input: { limit?: number }): Promise<unknown>;
  opsCheckCouponStock(input: { accountId?: string }): Promise<unknown>;
  opsGetProfitSummary(input: { accountId?: string; goodsKind?: 'physical' | 'virtual'; from?: string; to?: string }): Promise<unknown>;
  opsGetInventoryAging(input: { accountId?: string }): Promise<unknown>;
  opsUpdateOrderCost(input: { orderId: string; goodsKind?: 'physical' | 'virtual'; refundYuan?: number; itemCostYuan?: number; shippingCostYuan?: number; extraCostYuan?: number; platformFeeYuan?: number; note?: string | null }): Promise<unknown>;
  opsGetLedgerSettings(): Promise<unknown>;
  opsUpdateLedgerSettings(input: { platformFeeBps?: number; defaultPhysicalShippingYuan?: number }): Promise<unknown>;
  opsRecomputeLedger(input: { accountId?: string; forceOverride?: boolean }): Promise<unknown>;
  opsGetGrowthPolicy(input: { accountId: string }): Promise<unknown>;
  opsUpdateGrowthPolicy(input: {
    accountId: string;
    allowPolish?: boolean;
    allowPriceStepDown?: boolean;
    executionMode?: 'dry_run' | 'approval_required' | 'auto';
    polishWindowStart?: string;
    polishWindowEnd?: string;
    maxPolishPerDay?: number;
    maxRepricePerDay?: number;
    minActionGapSeconds?: number;
    staleDaysThreshold?: number;
    stepDownPct?: number;
    stepDownCooldownHours?: number;
    clearCooldown?: boolean;
  }): Promise<unknown>;
  opsListStaleListings(input: { accountId?: string; enqueueSuggestions?: boolean }): Promise<unknown>;
  opsListGrowthJobs(input: { accountId?: string; status?: ListingActionJobStatus; actionKind?: ListingActionKind; limit?: number }): Promise<unknown>;
  opsApproveListingAction(input: { jobId: string }): Promise<unknown>;
  opsRejectListingAction(input: { jobId: string }): Promise<unknown>;
  opsPolishListing(input: { productId: string; dryRun?: boolean }): Promise<unknown>;

  authorize(meta: McpToolCallMeta): Promise<void>;
  audit?(meta: McpToolCallMeta, args: Record<string, unknown>, ok: boolean, errorCode?: string): Promise<void>;
}

export function formatToolSuccess(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function formatToolError(code: string, message: string, details?: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, null, 2),
      },
    ],
  };
}

export async function runMcpTool(
  backend: FishAgentMcpBackend,
  meta: McpToolCallMeta,
  args: Record<string, unknown>,
  execute: () => Promise<unknown>,
) {
  try {
    await backend.authorize(meta);
    const data = await execute();
    await backend.audit?.(meta, args, true);
    return formatToolSuccess(data);
  } catch (error) {
    const code = error instanceof ServiceError ? error.code : 'MCP_TOOL_ERROR';
    const message = error instanceof Error ? error.message : 'tool execution failed';
    const details = error instanceof ServiceError ? error.details : undefined;
    await backend.audit?.(meta, args, false, code).catch(() => undefined);
    return formatToolError(code, message, details);
  }
}

export function assertMcpConfirmed(confirmed: boolean, message: string): void {
  if (confirmed !== true) {
    throw new ServiceError(409, 'CONFIRMATION_REQUIRED', message);
  }
}

export function normalizeAutomationPatchForApi(config: ProductAutomationConfigPatchInput): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (config.paidAutoDelivery) out.paidAutoDelivery = { ...config.paidAutoDelivery };
  if (config.unpaidAutoReprice) {
    const { targetPriceYuan, targetPriceMinor, ...rest } = config.unpaidAutoReprice;
    const resolvedMinor = targetPriceYuan !== undefined ? Math.round(targetPriceYuan * 100) : targetPriceMinor;
    out.unpaidAutoReprice = { ...rest, ...(resolvedMinor !== undefined ? { targetPriceMinor: resolvedMinor } : {}) };
  }
  if (config.reviewGift) out.reviewGift = { ...config.reviewGift };
  if (config.reviewReminder) out.reviewReminder = { ...config.reviewReminder };
  return out;
}
