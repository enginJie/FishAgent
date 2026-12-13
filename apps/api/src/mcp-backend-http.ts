import { createId } from './security.js';
import { ServiceError } from './services.js';
import { normalizeAutomationPatchForApi, type FishAgentMcpBackend } from './mcp-types.js';

/**
 * HTTP proxy backend used by `mcp-stdio.ts` so stdio MCP clients go through
 * the exact same Bearer API Key authentication, rate limiting, and audit path.
 */
export function createHttpProxyMcpBackend(options: {
  apiBaseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): FishAgentMcpBackend {
  const baseUrl = options.apiBaseUrl.replace(/\/$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;

  async function apiCall(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>,
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.apiKey}`,
      accept: 'application/json',
      ...extraHeaders,
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45_000),
    });
    const parsed = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      data?: unknown;
      message?: string;
      error?: { code?: string; details?: unknown };
    };
    if (!response.ok || parsed.success === false) {
      throw new ServiceError(
        response.status || 502,
        parsed.error?.code ?? `HTTP_${response.status}`,
        parsed.message ?? `API request failed (${response.status})`,
        parsed.error?.details,
      );
    }
    return parsed.data ?? parsed;
  }

  function qs(entries: Record<string, string | number | undefined>): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(entries)) {
      if (value !== undefined && value !== '') params.set(key, String(value));
    }
    const text = params.toString();
    return text ? `?${text}` : '';
  }

  function idempotency(key?: string): Record<string, string> {
    return { 'idempotency-key': key ?? `mcp-${createId()}` };
  }

  return {
    async authorize() {
      // Enforced remotely by the FishAgent HTTP API using the Bearer API Key.
    },

    // ---- Notifications ----
    listNotificationChannels: () => apiCall('GET', '/api/v1/notifications/channels'),
    updateNotificationChannel: (input) => apiCall('PATCH', `/api/v1/notifications/channels/${encodeURIComponent(input.channelId)}`, {
      name: input.name,
      enabled: input.enabled,
      config: input.config,
      eventTypes: input.eventTypes,
      accountIds: input.accountIds,
      quietHours: input.quietHours,
    }),
    pollNotificationInbox: (input) => apiCall('POST', '/api/v1/notifications/inbox/poll', input),
    ackNotificationInbox: (input) => apiCall('POST', '/api/v1/notifications/inbox/ack', input),
    listNotificationDeliveries: (input) => apiCall('GET', `/api/v1/notifications/deliveries${qs(input)}`),
    testNotificationChannel: (input) => apiCall('POST', `/api/v1/notifications/channels/${encodeURIComponent(input.channelId)}/test`, {}),

    // ---- Accounts & Health ----
    listAccounts: (input) => apiCall('GET', `/api/v1/accounts${qs(input)}`),
    async getAccount(input) {
      const [account, connection] = await Promise.all([
        apiCall('GET', `/api/v1/accounts/${encodeURIComponent(input.accountId)}`),
        apiCall('GET', `/api/v1/accounts/${encodeURIComponent(input.accountId)}/connection`),
      ]);
      return { account, connection };
    },
    verifyAccountConnection: (input) => apiCall('POST', `/api/v1/accounts/${encodeURIComponent(input.accountId)}/connection/verify`, {}, idempotency()),
    listRiskNotifications: () => apiCall('GET', '/api/v1/accounts/risk-notifications'),
    markRiskNotificationRead: (input) => apiCall('POST', `/api/v1/accounts/risk-notifications/${encodeURIComponent(input.notificationId)}/read`, {}, idempotency()),
    getAccountMarketPolicy: (input) => apiCall('GET', `/api/v1/accounts/${encodeURIComponent(input.accountId)}/market-policy`),
    updateAccountMarketPolicy: (input) => apiCall('PATCH', `/api/v1/accounts/${encodeURIComponent(input.accountId)}/market-policy`, {
      allowMarketScan: input.allowMarketScan,
      clearCooldown: input.clearCooldown,
    }),

    // ---- Analytics ----
    getDashboard: (input) => apiCall('GET', `/api/v1/dashboard/snapshot${qs(input)}`),
    getAgentDynamics: (input) => apiCall('GET', `/api/v1/auto-reply/activity/summary${qs(input)}`),

    // ---- Products ----
    listProducts: (input) => apiCall('GET', `/api/v1/products${qs(input)}`),
    getProduct: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}`),
    getProductXianyuDetail: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/xianyu-detail`),
    refreshProductXianyuDetail: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/xianyu-detail/refresh`, {}, idempotency()),
    syncProducts: (input) => apiCall('POST', '/api/v1/products/sync', {
      accountId: input.accountId,
      pageSize: input.pageSize,
      maxPages: input.maxPages,
    }, idempotency()),
    createProductDraft: (input) => apiCall('POST', '/api/v1/products', {
      accountId: input.accountId,
      title: input.title,
      description: input.description,
      categoryCode: input.categoryCode,
      defaultReplyTemplate: input.defaultReplyTemplate,
      knowledgeBase: input.knowledgeBase,
      priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
    }, idempotency()),
    updateProduct: (input) => {
      const body: Record<string, unknown> = { expectedVersion: input.expectedVersion };
      if (input.title !== undefined) body.title = input.title;
      if (input.description !== undefined) body.description = input.description;
      if (input.categoryCode !== undefined) body.categoryCode = input.categoryCode;
      if (input.defaultReplyTemplate !== undefined) body.defaultReplyTemplate = input.defaultReplyTemplate;
      if (input.knowledgeBase !== undefined) body.knowledgeBase = input.knowledgeBase;
      if (input.priceYuan !== undefined) body.priceMinor = input.priceYuan === null ? null : Math.round(input.priceYuan * 100);
      return apiCall('PATCH', `/api/v1/products/${encodeURIComponent(input.productId)}`, body, {
        ...idempotency(),
        'if-match-version': String(input.expectedVersion),
      });
    },
    deleteProductDraft: (input) => apiCall('DELETE', `/api/v1/products/${encodeURIComponent(input.productId)}`, undefined, idempotency()),
    getProductRemoteEditDetail: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/remote-edit-detail`),
    downshelfProduct: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/downshelf`, { reason: input.reason }, idempotency()),
    editRemoteProduct: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/remote-edit`, {
      title: input.title,
      description: input.description,
      priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
      originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
      postageMode: input.postageMode,
      postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
      allowBelowHardFloor: input.allowBelowHardFloor,
    }, idempotency()),
    reshelfProduct: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/reshelf`, {
      title: input.title,
      description: input.description,
      priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
      originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
      postageMode: input.postageMode,
      postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
      allowBelowHardFloor: input.allowBelowHardFloor,
    }, idempotency()),
    deleteRemoteProduct: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/remote-delete`, { reason: input.reason }, idempotency()),
    optimizeProductDescription: (input) => apiCall('POST', '/api/v1/products/publish/optimize-description', {
      accountId: input.accountId,
      title: input.title,
      description: input.description,
    }, idempotency()),
    previewProductPublish: (input) => apiCall('POST', '/api/v1/products/publish/preview', {
      accountId: input.accountId,
      title: input.title,
      description: input.description,
      images: input.images,
    }, idempotency()),
    publishProduct: (input) => apiCall('POST', '/api/v1/products/publish', {
      accountId: input.accountId,
      title: input.title,
      description: input.description,
      categoryCode: input.categoryCode,
      priceMinor: Math.round(input.priceYuan * 100),
      originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
      postageMode: input.postageMode,
      postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
      location: input.location,
      specOverrides: input.specOverrides,
      images: input.images,
    }, idempotency()),
    getProductAutomation: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/automation`),
    updateProductAutomation: (input) => apiCall('PUT', `/api/v1/products/${encodeURIComponent(input.productId)}/automation`, {
      expectedVersion: input.expectedVersion,
      config: normalizeAutomationPatchForApi(input.config),
    }, { ...idempotency(), 'if-match-version': String(input.expectedVersion) }),
    batchUpdateProductAutomation: (input) => apiCall('POST', '/api/v1/products/automation/batch', {
      productIds: input.productIds,
      expectedConfigVersions: input.expectedConfigVersions,
      config: normalizeAutomationPatchForApi(input.config),
    }, idempotency()),
    generateProductKnowledgeBase: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/knowledge-base/generate-from-conversations`, {
      expectedVersion: input.expectedVersion,
    }, { ...idempotency(), 'if-match-version': String(input.expectedVersion) }),
    optimizeProductKnowledgeBase: (input) => apiCall('POST', `/api/v1/products/${encodeURIComponent(input.productId)}/knowledge-base/optimize`, {
      expectedVersion: input.expectedVersion,
    }, { ...idempotency(), 'if-match-version': String(input.expectedVersion) }),
    opsGetProductCost: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/cost-profile`),
    opsSetProductCost: (input) => apiCall('PUT', `/api/v1/products/${encodeURIComponent(input.productId)}/cost-profile`, {
      purchaseCostMinor: input.purchaseCostYuan === null ? null : input.purchaseCostYuan === undefined ? undefined : Math.round(input.purchaseCostYuan * 100),
      refurbishCostMinor: input.refurbishCostYuan === undefined ? undefined : Math.round(input.refurbishCostYuan * 100),
      defaultShippingCostMinor: input.defaultShippingCostYuan === null ? null : input.defaultShippingCostYuan === undefined ? undefined : Math.round(input.defaultShippingCostYuan * 100),
      quantityOnHand: input.quantityOnHand,
      acquiredAt: input.acquiredAt,
      sourceNote: input.sourceNote,
    }),

    // ---- Coupons ----
    listCoupons: (input) => apiCall('GET', `/api/v1/coupons/batches${qs(input)}`),
    getCouponBatch: (input) => apiCall('GET', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}`),
    createCouponBatch: (input) => apiCall('POST', '/api/v1/coupons/batches', {
      accountId: input.accountId,
      label: input.label,
      purpose: input.purpose,
      metadata: input.metadata,
    }, idempotency()),
    updateCouponBatch: (input) => apiCall('PATCH', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}`, {
      label: input.label,
      purpose: input.purpose,
      status: input.status,
      metadata: input.metadata,
    }, idempotency()),
    deleteCouponBatch: (input) => apiCall('DELETE', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}`, undefined, idempotency()),
    importCouponItems: (input) => apiCall('POST', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/items/import`, {
      items: input.items,
    }, idempotency()),
    bindCouponProduct: (input) => apiCall('POST', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/bind`, {
      productId: input.productId,
    }, idempotency()),
    unbindCouponProduct: (input) => apiCall('POST', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/unbind`, {
      productId: input.productId,
    }, idempotency()),
    voidCouponBatch: (input) => apiCall('POST', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/void`, {}, idempotency()),
    opsGetCouponBatchCost: (input) => apiCall('GET', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/cost`),
    opsSetCouponBatchCost: (input) => apiCall('PUT', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/cost`, {
      unitCostMinor: Math.round(input.unitCostYuan * 100),
      supplierNote: input.supplierNote,
    }),
    opsGetCouponStockAlert: (input) => apiCall('GET', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/stock-alert`),
    opsSetCouponStockAlert: (input) => apiCall('PUT', `/api/v1/coupons/batches/${encodeURIComponent(input.batchId)}/stock-alert`, {
      enabled: input.enabled,
      lowStockThreshold: input.lowStockThreshold,
      lowDaysThreshold: input.lowDaysThreshold,
      cooldownHours: input.cooldownHours,
    }),

    // ---- Orders ----
    listOrders: (input) => apiCall('GET', `/api/v1/orders${qs(input)}`),
    getOrder: (input) => apiCall('GET', `/api/v1/orders/${encodeURIComponent(input.orderNo)}${qs({ accountId: input.accountId })}`),
    refreshOrders: (input) => apiCall('POST', '/api/v1/orders/refresh', {
      accountId: input.accountId,
      pageSize: input.pageSize,
      maxPages: input.maxPages,
    }, idempotency()),
    previewOrderDelivery: (input) => apiCall('POST', `/api/v1/orders/${encodeURIComponent(input.orderNo)}/delivery-preview`, {
      accountId: input.accountId,
      deliveryType: input.deliveryType,
      couponBatchIds: input.couponBatchIds,
      trackingRef: input.trackingRef,
    }),
    deliverOrder: (input) => apiCall('POST', `/api/v1/orders/${encodeURIComponent(input.orderNo)}/deliver`, {
      accountId: input.accountId,
      deliveryType: input.deliveryType,
      couponBatchIds: input.couponBatchIds,
      trackingRef: input.trackingRef,
      tradeText: input.tradeText,
    }, idempotency(input.idempotencyKey)),
    retryOrderDelivery: (input) => apiCall('POST', `/api/v1/orders/${encodeURIComponent(input.orderNo)}/retry`, {
      accountId: input.accountId,
    }, idempotency(input.idempotencyKey)),
    cancelOrderDelivery: (input) => apiCall('POST', `/api/v1/orders/${encodeURIComponent(input.orderNo)}/cancel`, {
      accountId: input.accountId,
    }, idempotency()),

    // ---- Conversations & Auto-Reply ----
    listConversations: (input) => apiCall('GET', `/api/v1/conversations${qs({ ...input, refreshExternal: 'false' })}`),
    listConversationMessages: (input) => apiCall('GET', `/api/v1/conversations/${encodeURIComponent(input.conversationId)}/messages${qs({ limit: input.limit, refreshExternal: 'false' })}`),
    sendConversationMessage: (input) => apiCall('POST', `/api/v1/conversations/${encodeURIComponent(input.conversationId)}/messages`, { text: input.text }, idempotency(input.idempotencyKey)),
    markConversationRead: (input) => apiCall('POST', `/api/v1/conversations/${encodeURIComponent(input.conversationId)}/read`, {}),
    getAutoReplySettings: (input) => apiCall('GET', `/api/v1/settings/agent${qs({ accountId: input.accountId })}`),
    updateAutoReplySettings: (input) => apiCall('PATCH', '/api/v1/settings/agent', {
      accountId: input.accountId,
      expectedVersion: input.expectedVersion,
      ...input.patch,
    }, idempotency()),

    // ---- Workspace ----
    async startWorkspaceRun(input) {
      let sessionId = input.sessionId;
      if (!sessionId) {
        const created = (await apiCall('POST', '/api/v1/workspace/agent-sessions', {
          accountId: input.accountId,
          title: input.title ?? `MCP · ${input.instruction.slice(0, 24)}`,
          instruction: input.instruction,
        }, idempotency(`mcp-sess-${createId()}`))) as { id: string };
        sessionId = created.id;
      }
      return apiCall('POST', '/api/v1/workspace/runs', {
        accountId: input.accountId,
        sessionId,
        instruction: input.instruction,
      }, idempotency(`mcp-run-${createId()}`));
    },
    resolveWorkspaceConfirmation: (input) => apiCall(
      'POST',
      `/api/v1/workspace/runs/${encodeURIComponent(input.runId)}/${input.decision}`,
      { expectedVersion: input.expectedVersion },
      idempotency(`mcp-${input.decision}-${createId()}`),
    ),

    // ---- Market Intelligence ----
    marketSearchItems: (input) => apiCall('POST', '/api/v1/market/search', {
      accountId: input.accountId,
      keyword: input.keyword,
      minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
      maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
      excludeKeywords: input.excludeKeywords,
      limit: input.limit,
    }),
    marketListRules: (input) => apiCall('GET', `/api/v1/market/rules${qs({ enabled: input.enabled === undefined ? undefined : String(input.enabled) })}`),
    marketUpsertRule: (input) => {
      const payload = {
        monitorAccountId: input.monitorAccountId,
        name: input.name,
        ruleType: input.ruleType,
        queryKeyword: input.queryKeyword,
        targetItemId: input.targetItemId,
        excludeKeywords: input.excludeKeywords,
        minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
        maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
        discountThresholdPct: input.discountThresholdPct,
        cityFilter: input.cityFilter,
        freeShippingOnly: input.freeShippingOnly,
        personalSellerOnly: input.personalSellerOnly,
        pollIntervalSeconds: input.pollIntervalSeconds,
        aiFilterEnabled: input.aiFilterEnabled,
        aiMinScore: input.aiMinScore,
        aiCustomCriteria: input.aiCustomCriteria,
        actionMode: input.actionMode,
        inquireTemplate: input.inquireTemplate,
        inquireMaxPerDay: input.inquireMaxPerDay,
        enabled: input.enabled,
      };
      return input.ruleId
        ? apiCall('PATCH', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}`, payload)
        : apiCall('POST', '/api/v1/market/rules', payload);
    },
    marketDeleteRule: (input) => apiCall('DELETE', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}`),
    marketRunRuleNow: (input) => apiCall('POST', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}/run-now`, {}),
    marketGetItemHistory: (input) => apiCall('GET', `/api/v1/market/items/${encodeURIComponent(input.itemIdOrExternalId)}/price-history${qs({ limit: input.limit })}`),
    marketGetBenchmark: (input) => apiCall('GET', `/api/v1/market/rules/${encodeURIComponent(input.ruleId)}/benchmark`),
    marketListDeals: (input) => apiCall('GET', `/api/v1/market/deals${qs(input)}`),
    marketEvaluateItem: (input) => apiCall('POST', `/api/v1/market/items/${encodeURIComponent(input.externalItemId)}/evaluate`, {
      accountId: input.accountId,
      customCriteria: input.customCriteria,
    }),
    marketInquireDeal: (input) => apiCall('POST', `/api/v1/market/deals/${encodeURIComponent(input.dealId)}/inquire`, {
      accountId: input.accountId,
      message: input.message,
    }),
    marketConvertDealToDraft: (input) => apiCall('POST', `/api/v1/market/deals/${encodeURIComponent(input.dealId)}/convert-to-product-draft`, {
      targetAccountId: input.targetAccountId,
      priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
      title: input.title,
    }),
    marketListInquiries: (input) => apiCall('GET', `/api/v1/market/inquiries${qs(input)}`),

    // ---- Ops Center ----
    opsListBuyerRisk: (input) => apiCall('GET', `/api/v1/ops/buyer-risk${qs(input)}`),
    opsUpsertBuyerRisk: (input) => apiCall('POST', '/api/v1/ops/buyer-risk', { ...input, source: 'mcp' }),
    opsDeleteBuyerRisk: (input) => apiCall('DELETE', `/api/v1/ops/buyer-risk/${encodeURIComponent(input.entryId)}`),
    opsGetProductPricing: (input) => apiCall('GET', `/api/v1/products/${encodeURIComponent(input.productId)}/pricing-policy`),
    opsSetProductPricing: (input) => apiCall('PUT', `/api/v1/products/${encodeURIComponent(input.productId)}/pricing-policy`, {
      goodsKind: input.goodsKind,
      firstOfferFloorMinor: input.firstOfferFloorYuan === null ? null : input.firstOfferFloorYuan === undefined ? undefined : Math.round(input.firstOfferFloorYuan * 100),
      hardFloorMinor: input.hardFloorYuan === null ? null : input.hardFloorYuan === undefined ? undefined : Math.round(input.hardFloorYuan * 100),
      freeShippingFloorMinor: input.freeShippingFloorYuan === null ? null : input.freeShippingFloorYuan === undefined ? undefined : Math.round(input.freeShippingFloorYuan * 100),
      agingRelaxEnabled: input.agingRelaxEnabled,
      agingDaysThreshold: input.agingDaysThreshold,
      agingExtraDiscountMinor: input.agingExtraDiscountYuan === undefined ? undefined : Math.round(input.agingExtraDiscountYuan * 100),
      linkedMarketRuleId: input.linkedMarketRuleId,
      negotiationNotes: input.negotiationNotes,
    }),
    opsGetBusinessSummary: (input) => apiCall('POST', '/api/v1/ops/digests/preview', input),
    opsSendDigestNow: (input) => input.scheduleId
      ? apiCall('POST', `/api/v1/ops/digests/schedules/${encodeURIComponent(input.scheduleId)}/send-now`, {})
      : apiCall('POST', '/api/v1/ops/digests/send-now', { windowHours: input.windowHours }),
    opsListDigestSchedules: () => apiCall('GET', '/api/v1/ops/digests/schedules'),
    opsUpsertDigestSchedule: (input) => {
      const payload = {
        name: input.name,
        enabled: input.enabled,
        cadence: input.cadence,
        sendHour: input.sendHour,
        sendMinute: input.sendMinute,
        weekday: input.weekday,
        timezone: input.timezone,
        accountIds: input.accountIds,
        staleDaysThreshold: input.staleDaysThreshold,
        lowStockThreshold: input.lowStockThreshold,
      };
      return input.scheduleId
        ? apiCall('PATCH', `/api/v1/ops/digests/schedules/${encodeURIComponent(input.scheduleId)}`, payload)
        : apiCall('POST', '/api/v1/ops/digests/schedules', payload);
    },
    opsDeleteDigestSchedule: (input) => apiCall('DELETE', `/api/v1/ops/digests/schedules/${encodeURIComponent(input.scheduleId)}`),
    opsListDigestRuns: (input) => apiCall('GET', `/api/v1/ops/digests/runs${qs(input)}`),
    opsCheckCouponStock: (input) => apiCall('GET', `/api/v1/ops/stock-alerts${qs(input)}`),
    opsGetProfitSummary: (input) => apiCall('GET', `/api/v1/ops/ledger/summary${qs(input)}`),
    opsGetInventoryAging: (input) => apiCall('GET', `/api/v1/ops/ledger/inventory-aging${qs(input)}`),
    opsUpdateOrderCost: (input) => apiCall('PATCH', `/api/v1/ops/ledger/orders/${encodeURIComponent(input.orderId)}`, {
      goodsKind: input.goodsKind,
      refundMinor: input.refundYuan === undefined ? undefined : Math.round(input.refundYuan * 100),
      itemCostMinor: input.itemCostYuan === undefined ? undefined : Math.round(input.itemCostYuan * 100),
      shippingCostMinor: input.shippingCostYuan === undefined ? undefined : Math.round(input.shippingCostYuan * 100),
      extraCostMinor: input.extraCostYuan === undefined ? undefined : Math.round(input.extraCostYuan * 100),
      platformFeeMinor: input.platformFeeYuan === undefined ? undefined : Math.round(input.platformFeeYuan * 100),
      note: input.note,
    }),
    opsGetLedgerSettings: () => apiCall('GET', '/api/v1/ops/ledger/settings'),
    opsUpdateLedgerSettings: (input) => apiCall('PUT', '/api/v1/ops/ledger/settings', {
      platformFeeBps: input.platformFeeBps,
      defaultPhysicalShippingMinor: input.defaultPhysicalShippingYuan === undefined ? undefined : Math.round(input.defaultPhysicalShippingYuan * 100),
    }),
    opsRecomputeLedger: (input) => apiCall('POST', '/api/v1/ops/ledger/recompute', {
      accountId: input.accountId,
      forceOverride: input.forceOverride,
    }),
    opsGetGrowthPolicy: (input) => apiCall('GET', `/api/v1/ops/growth/accounts/${encodeURIComponent(input.accountId)}/policy`),
    opsUpdateGrowthPolicy: (input) => apiCall('PUT', `/api/v1/ops/growth/accounts/${encodeURIComponent(input.accountId)}/policy`, {
      allowPolish: input.allowPolish,
      allowPriceStepDown: input.allowPriceStepDown,
      executionMode: input.executionMode,
      polishWindowStart: input.polishWindowStart,
      polishWindowEnd: input.polishWindowEnd,
      maxPolishPerDay: input.maxPolishPerDay,
      maxRepricePerDay: input.maxRepricePerDay,
      minActionGapSeconds: input.minActionGapSeconds,
      staleDaysThreshold: input.staleDaysThreshold,
      stepDownPct: input.stepDownPct,
      stepDownCooldownHours: input.stepDownCooldownHours,
      clearCooldown: input.clearCooldown,
    }),
    opsListStaleListings: (input) => input.enqueueSuggestions
      ? apiCall('POST', '/api/v1/ops/growth/diagnostics/scan', { accountId: input.accountId })
      : apiCall('GET', `/api/v1/ops/growth/diagnostics${qs({ accountId: input.accountId })}`),
    opsListGrowthJobs: (input) => apiCall('GET', `/api/v1/ops/growth/jobs${qs(input)}`),
    opsApproveListingAction: (input) => apiCall('POST', `/api/v1/ops/growth/jobs/${encodeURIComponent(input.jobId)}/approve`, {}),
    opsRejectListingAction: (input) => apiCall('POST', `/api/v1/ops/growth/jobs/${encodeURIComponent(input.jobId)}/reject`, {}),
    opsPolishListing: (input) => apiCall('POST', `/api/v1/ops/growth/products/${encodeURIComponent(input.productId)}/polish-now`, { dryRun: input.dryRun }),
  };
}
