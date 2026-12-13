import { connectionView } from './account-connection.js';
import { accountOverviews } from './account-overview.js';
import { assertApiKeyAccountAllowed, assertApiKeyNotificationChannelConfigSafe, filterByApiKeyAccounts } from './api-key-route-policy.js';
import type { AppRuntime } from './app.js';
import type { ProductRecord } from './domain.js';
import type { NotificationDeliveryStatus, NotificationEventType } from './notification-domain.js';
import type { ProductPublishLocationInput } from './product-publish.js';
import { resolvePublishImages } from './product-publish-images.js';
import { createId, digestJson } from './security.js';
import { ServiceError, type AuthContext } from './services.js';
import { normalizeAutomationPatchForApi, type FishAgentMcpBackend } from './mcp-types.js';

function toProductView(product: ProductRecord) {
  const { attributes, ...rest } = product;
  return { ...rest, attributesJson: attributes };
}

function normalizeLocation(value: string | ProductPublishLocationInput | undefined): ProductPublishLocationInput | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return value;
  const label = value.trim();
  if (!label) return undefined;
  const parts = label.split(/[\s,，]+/u).map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 3) return { province: parts[0], city: parts[1], area: parts.slice(2).join(' '), poiName: label };
  if (parts.length === 2) return { province: parts[0], city: parts[1], poiName: label };
  return { poiName: label };
}

function sanitizeChannelConfig(config: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!config) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (/secret|password|token/i.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

/**
 * Direct in-process backend used by `/mcp` Streamable HTTP endpoint.
 * Strictly enforces API key scopes, restricted account intersection, and audit logging.
 */
export function createDirectMcpBackend(runtime: AppRuntime, authContext: AuthContext, traceId: string): FishAgentMcpBackend {
  const adminId = authContext.admin.id;
  const requestId = `mcp_${createId()}`;

  return {
    async authorize(meta) {
      if (authContext.authMethod === 'api_key' && !authContext.apiKeyScopes?.has(meta.requiredScope)) {
        throw new ServiceError(403, 'API_KEY_SCOPE_FORBIDDEN', `missing required api key scope: ${meta.requiredScope}`, { requiredScope: meta.requiredScope });
      }
    },

    async audit(meta, args, ok, errorCode) {
      await runtime.store.recordAudit({
        id: createId(),
        actorType: authContext.authMethod === 'api_key' ? 'api_key' : 'admin',
        actorId: adminId,
        action: `mcp.tool.${meta.toolName}`,
        targetRef: authContext.apiKeyId ?? authContext.session.id,
        requestId,
        traceId,
        payloadDigest: digestJson({ tool: meta.toolName, ok, errorCode: errorCode ?? null, argsKeys: Object.keys(args) }),
        reason: errorCode,
        createdAt: new Date().toISOString(),
      });
    },

    // ---- Notifications ----
    async listNotificationChannels() {
      return { items: await runtime.notifications.listChannels(adminId) };
    },

    async updateNotificationChannel(input) {
      for (const accountId of input.accountIds ?? []) {
        assertApiKeyAccountAllowed(authContext, accountId);
      }
      const existingChannel = authContext.authMethod === 'api_key'
        ? await runtime.notifications.getChannel(adminId, input.channelId)
        : undefined;
      assertApiKeyNotificationChannelConfigSafe(authContext, { config: input.config, existingChannel });
      const channel = await runtime.notifications.updateChannel({
        adminId,
        channelId: input.channelId,
        name: input.name,
        enabled: input.enabled,
        config: sanitizeChannelConfig(input.config),
        eventTypes: input.eventTypes,
        accountIds: input.accountIds,
        quietHours: input.quietHours,
        requestId,
        traceId,
      });
      return { channel };
    },

    async pollNotificationInbox(input) {
      return { items: await runtime.notifications.pollInbox(adminId, input) };
    },

    async ackNotificationInbox(input) {
      return { acknowledged: await runtime.notifications.ackInbox(adminId, input.deliveryIds) };
    },

    async listNotificationDeliveries(input) {
      return {
        items: await runtime.notifications.listDeliveries(adminId, {
          channelId: input.channelId,
          eventType: input.eventType as NotificationEventType | undefined,
          status: input.status as NotificationDeliveryStatus | undefined,
          limit: input.limit,
        }),
      };
    },

    async testNotificationChannel(input) {
      return runtime.notifications.testChannel({ adminId, channelId: input.channelId, requestId, traceId });
    },

    // ---- Accounts & Health ----
    async listAccounts(input) {
      const page = await runtime.accounts.list(adminId, {
        search: input.search,
        status: input.status as import('./domain.js').AccountStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const scoped = filterByApiKeyAccounts(authContext, page.items, 'id');
      const items = await accountOverviews(scoped, adminId, runtime.autoReplyAgentSettings);
      return { ...page, items, total: authContext.restrictedAccountIds ? items.length : page.total };
    },

    async getAccount(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const account = await runtime.accounts.get(adminId, input.accountId);
      const [overview] = await accountOverviews([account], adminId, runtime.autoReplyAgentSettings);
      return { account: overview, connection: connectionView(account) };
    },

    async verifyAccountConnection(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      await runtime.accounts.get(adminId, input.accountId);
      const verificationExpected = structuredClone(await runtime.store.getCredential(adminId, input.accountId));
      const verification = await runtime.xianyu.verifyLogin(adminId, input.accountId);
      if (verification.success) {
        await runtime.credentials.verify({
          expected: (verification.credential ?? verificationExpected) as import('./domain.js').CredentialRecord | undefined,
          adminId,
          accountId: input.accountId,
          status: 'active',
          requestId,
          traceId,
        });
        void runtime.xianyuIm.startListener(adminId, input.accountId).catch(() => undefined);
      } else if (verification.accountInvalid) {
        try {
          await runtime.credentials.verify({
            expected: (verification.credential ?? verificationExpected) as import('./domain.js').CredentialRecord | undefined,
            adminId,
            accountId: input.accountId,
            status: 'expired',
            requestId,
            traceId,
          });
        } catch {
          // Missing credential remains a verification failure
        }
      }
      return {
        success: verification.success,
        accountInvalid: verification.accountInvalid,
        errorCode: verification.errorCode,
        message: verification.message,
      };
    },

    async listRiskNotifications() {
      const items = filterByApiKeyAccounts(authContext, await runtime.store.listRiskNotifications(adminId));
      return { items };
    },

    async markRiskNotificationRead(input) {
      if (authContext.restrictedAccountIds) {
        const target = await runtime.store.getRiskNotification(adminId, input.notificationId);
        if (target) assertApiKeyAccountAllowed(authContext, target.accountId);
      }
      return { acknowledged: await runtime.store.acknowledgeRiskNotification(adminId, input.notificationId) };
    },

    async getAccountMarketPolicy(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return { policy: await runtime.market.getAccountPolicy(adminId, input.accountId) };
    },

    async updateAccountMarketPolicy(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const policy = await runtime.market.updateAccountPolicy({
        adminId,
        accountId: input.accountId,
        allowMarketScan: input.allowMarketScan,
        clearCooldown: input.clearCooldown,
        requestId,
        traceId,
      });
      return { policy };
    },

    // ---- Analytics ----
    async getDashboard(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.dashboard.getSnapshot(adminId, {
        accountId: input.accountId,
        range: input.range ?? '7d',
        from: input.from,
        to: input.to,
      });
    },

    async getAgentDynamics(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const now = new Date();
      const to = input.to ?? now.toISOString();
      const from = input.from ?? new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      return runtime.autoReplyActivity.summary({ adminId, accountId: input.accountId, from, to });
    },

    // ---- Products ----
    async listProducts(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.products.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        status: input.status as import('./domain.js').ProductStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items: items.map((item) => ({
          id: item.id,
          accountId: item.accountId,
          externalProductRef: item.externalProductRef,
          title: item.title,
          status: item.status,
          source: item.source,
          configVersion: item.configVersion,
          priceMinor: item.priceMinor,
          hasKnowledgeBase: Boolean(item.knowledgeBase?.trim()),
          updatedAt: item.updatedAt,
        })),
      };
    },

    async getProduct(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      return toProductView(product);
    },

    async getProductXianyuDetail(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      return runtime.xianyuItemDetail.get({
        adminId,
        productId: input.productId,
        refresh: false,
        requestId,
        traceId,
      });
    },

    async refreshProductXianyuDetail(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      return runtime.xianyuItemDetail.get({
        adminId,
        productId: input.productId,
        refresh: true,
        requestId,
        traceId,
      });
    },

    async syncProducts(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const result = await runtime.productSync.sync({
        adminId,
        accountId: input.accountId,
        pageSize: input.pageSize,
        maxPages: input.maxPages,
        requestId,
        traceId,
      });
      return { ...result, items: result.items.map(toProductView) };
    },

    async createProductDraft(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const product = await runtime.products.create({
        adminId,
        accountId: input.accountId,
        title: input.title,
        description: input.description,
        categoryCode: input.categoryCode,
        defaultReplyTemplate: input.defaultReplyTemplate,
        knowledgeBase: input.knowledgeBase,
        priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
        requestId,
        traceId,
      });
      return toProductView(product);
    },

    async updateProduct(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const patch: Record<string, unknown> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.description !== undefined) patch.description = input.description;
      if (input.categoryCode !== undefined) patch.categoryCode = input.categoryCode;
      if (input.defaultReplyTemplate !== undefined) patch.defaultReplyTemplate = input.defaultReplyTemplate;
      if (input.knowledgeBase !== undefined) patch.knowledgeBase = input.knowledgeBase;
      if (input.priceYuan !== undefined) {
        patch.priceMinor = input.priceYuan === null ? null : Math.round(input.priceYuan * 100);
      }
      const updated = await runtime.products.update({
        adminId,
        productId: input.productId,
        expectedConfigVersion: input.expectedVersion,
        patch,
        requestId,
        traceId,
      });
      return toProductView(updated);
    },

    async deleteProductDraft(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const deleted = await runtime.products.deleteDraft({
        adminId,
        productId: input.productId,
        requestId,
        traceId,
        onDeleted: async (product) => {
          await runtime.objectStorage.deletePrefix(`products/${product.id}/`);
        },
      });
      return { deleted: true, product: toProductView(deleted) };
    },

    async getProductRemoteEditDetail(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const result = await runtime.productRemoteLifecycle.getRemoteEditDetail({
        adminId,
        productId: input.productId,
        requestId,
        traceId,
      });
      return { itemId: result.itemId, product: toProductView(result.product), remoteDetail: result.remoteDetail };
    },

    async downshelfProduct(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const result = await runtime.productRemoteLifecycle.downshelf({
        adminId,
        productId: input.productId,
        reason: input.reason,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async editRemoteProduct(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const result = await runtime.productRemoteLifecycle.remoteEdit({
        adminId,
        productId: input.productId,
        title: input.title,
        description: input.description,
        priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
        originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
        postageMode: input.postageMode,
        postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
        allowBelowHardFloor: input.allowBelowHardFloor,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async reshelfProduct(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const result = await runtime.productRemoteLifecycle.reshelf({
        adminId,
        productId: input.productId,
        title: input.title,
        description: input.description,
        priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
        originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
        postageMode: input.postageMode,
        postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
        allowBelowHardFloor: input.allowBelowHardFloor,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async deleteRemoteProduct(input) {
      const existing = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, existing.accountId);
      const result = await runtime.productRemoteLifecycle.remoteDelete({
        adminId,
        productId: input.productId,
        reason: input.reason,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async optimizeProductDescription(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.productPublisher.optimizeDescription({
        adminId,
        accountId: input.accountId,
        title: input.title,
        description: input.description,
        requestId,
        traceId,
      });
    },

    async previewProductPublish(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const images = await resolvePublishImages(input.images);
      return runtime.productPublisher.preview({
        adminId,
        accountId: input.accountId,
        title: input.title,
        description: input.description,
        images,
        requestId,
        traceId,
      });
    },

    async publishProduct(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const images = await resolvePublishImages(input.images);
      const published = await runtime.productPublisher.publish({
        adminId,
        accountId: input.accountId,
        title: input.title,
        description: input.description,
        categoryCode: input.categoryCode,
        priceMinor: Math.round(input.priceYuan * 100),
        originalPriceMinor: input.originalPriceYuan !== undefined ? Math.round(input.originalPriceYuan * 100) : undefined,
        postageMode: input.postageMode,
        postageMinor: input.postageYuan !== undefined ? Math.round(input.postageYuan * 100) : undefined,
        location: normalizeLocation(input.location),
        specOverrides: input.specOverrides,
        images,
        requestId,
        traceId,
      });
      return { ...published, product: toProductView(published.product) };
    },

    async getProductAutomation(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      return runtime.productAutomation.get(adminId, input.productId);
    },

    async updateProductAutomation(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      return runtime.productAutomation.update({
        adminId,
        productId: input.productId,
        expectedConfigVersion: input.expectedVersion,
        config: normalizeAutomationPatchForApi(input.config),
        requestId,
        traceId,
      });
    },

    async batchUpdateProductAutomation(input) {
      for (const productId of input.productIds) {
        const product = await runtime.products.get(adminId, productId);
        assertApiKeyAccountAllowed(authContext, product.accountId);
      }
      return runtime.productAutomation.updateBatch({
        adminId,
        productIds: input.productIds,
        expectedConfigVersions: input.expectedConfigVersions,
        config: normalizeAutomationPatchForApi(input.config),
        requestId,
        traceId,
      });
    },

    async generateProductKnowledgeBase(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      const result = await runtime.productKnowledgeBase.appendFromConversations({
        adminId,
        productId: input.productId,
        accountId: product.accountId,
        expectedConfigVersion: input.expectedVersion,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async optimizeProductKnowledgeBase(input) {
      const product = await runtime.products.get(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, product.accountId);
      const result = await runtime.productKnowledgeBase.optimize({
        adminId,
        productId: input.productId,
        accountId: product.accountId,
        expectedConfigVersion: input.expectedVersion,
        requestId,
        traceId,
      });
      return { ...result, product: toProductView(result.product) };
    },

    async opsGetProductCost(input) {
      const profile = await runtime.opsLedger.getProductCostProfile(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, profile.accountId);
      return { profile };
    },

    async opsSetProductCost(input) {
      const existing = await runtime.store.getProduct(adminId, input.productId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const profile = await runtime.opsLedger.upsertProductCostProfile({
        adminId,
        productId: input.productId,
        purchaseCostMinor: input.purchaseCostYuan === null ? null : input.purchaseCostYuan === undefined ? undefined : Math.round(input.purchaseCostYuan * 100),
        refurbishCostMinor: input.refurbishCostYuan === undefined ? undefined : Math.round(input.refurbishCostYuan * 100),
        defaultShippingCostMinor: input.defaultShippingCostYuan === null ? null : input.defaultShippingCostYuan === undefined ? undefined : Math.round(input.defaultShippingCostYuan * 100),
        quantityOnHand: input.quantityOnHand,
        acquiredAt: input.acquiredAt,
        sourceNote: input.sourceNote,
        requestId,
        traceId,
      });
      return { profile };
    },

    // ---- Coupons ----
    async listCoupons(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.coupons.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        status: input.status as import('./domain.js').CouponBatchStatus | undefined,
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items,
      };
    },

    async getCouponBatch(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.get(adminId, input.batchId);
    },

    async createCouponBatch(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.coupons.create({
        adminId,
        accountId: input.accountId,
        label: input.label,
        purpose: input.purpose,
        metadata: input.metadata,
        requestId,
        traceId,
      });
    },

    async updateCouponBatch(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.update({
        adminId,
        batchId: input.batchId,
        patch: {
          label: input.label,
          purpose: input.purpose,
          status: input.status,
          metadata: input.metadata,
        },
        requestId,
        traceId,
      });
    },

    async deleteCouponBatch(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.delete({ adminId, batchId: input.batchId, requestId, traceId });
    },

    async importCouponItems(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.importItems({ adminId, batchId: input.batchId, contents: input.items, requestId, traceId });
    },

    async bindCouponProduct(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const prod = await runtime.store.getProduct(adminId, input.productId);
      if (prod) assertApiKeyAccountAllowed(authContext, prod.accountId);
      return runtime.coupons.bind({ adminId, batchId: input.batchId, productId: input.productId, requestId, traceId });
    },

    async unbindCouponProduct(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.unbind({ adminId, batchId: input.batchId, productId: input.productId, requestId, traceId });
    },

    async voidCouponBatch(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      return runtime.coupons.void({ adminId, batchId: input.batchId, requestId, traceId });
    },

    async opsGetCouponBatchCost(input) {
      const cost = await runtime.opsLedger.getCouponBatchCost(adminId, input.batchId);
      assertApiKeyAccountAllowed(authContext, cost.accountId);
      return { cost };
    },

    async opsSetCouponBatchCost(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const cost = await runtime.opsLedger.upsertCouponBatchCost({
        adminId,
        batchId: input.batchId,
        unitCostMinor: Math.round(input.unitCostYuan * 100),
        supplierNote: input.supplierNote,
        requestId,
        traceId,
      });
      return { cost };
    },

    async opsGetCouponStockAlert(input) {
      const rule = await runtime.opsDigest.getCouponStockAlertRule(adminId, input.batchId);
      assertApiKeyAccountAllowed(authContext, rule.accountId);
      return { rule };
    },

    async opsSetCouponStockAlert(input) {
      const existing = await runtime.store.getCouponBatch(adminId, input.batchId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const rule = await runtime.opsDigest.upsertCouponStockAlertRule({
        adminId,
        batchId: input.batchId,
        enabled: input.enabled,
        lowStockThreshold: input.lowStockThreshold,
        lowDaysThreshold: input.lowDaysThreshold,
        cooldownHours: input.cooldownHours,
        requestId,
        traceId,
      });
      return { rule };
    },

    // ---- Orders ----
    async listOrders(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const page = await runtime.orders.list(adminId, {
        accountId: input.accountId,
        keyword: input.keyword,
        paymentStatus: input.paymentStatus as import('./domain.js').OrderListQuery['paymentStatus'],
        deliveryStatus: input.deliveryStatus as import('./domain.js').OrderListQuery['deliveryStatus'],
        page: input.page,
        pageSize: input.pageSize,
      });
      const items = filterByApiKeyAccounts(authContext, page.items);
      return {
        total: authContext.restrictedAccountIds ? items.length : page.total,
        page: page.page,
        pageSize: page.pageSize,
        items,
      };
    },

    async getOrder(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const detail = await runtime.orders.get({ adminId, orderNo: input.orderNo, accountId: input.accountId });
      assertApiKeyAccountAllowed(authContext, detail.accountId);
      return detail;
    },

    async refreshOrders(input) {
      let resolvedAccountId = input.accountId;
      if (resolvedAccountId) {
        assertApiKeyAccountAllowed(authContext, resolvedAccountId);
      } else if (authContext.restrictedAccountIds) {
        if (authContext.restrictedAccountIds.size === 1) {
          resolvedAccountId = [...authContext.restrictedAccountIds][0];
        } else {
          throw new ServiceError(422, 'VALIDATION_FAILED', 'accountId is required for restricted api key');
        }
      }
      return runtime.orders.refresh({
        adminId,
        accountId: resolvedAccountId,
        pageSize: input.pageSize,
        maxPages: input.maxPages,
        requestId,
        traceId,
      });
    },

    async previewOrderDelivery(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.orderDelivery.preview({
        adminId,
        accountId: input.accountId,
        orderNo: input.orderNo,
        deliveryType: input.deliveryType,
        couponBatchIds: input.couponBatchIds,
        trackingRef: input.trackingRef,
      });
    },

    async deliverOrder(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const result = await runtime.orderDelivery.deliver({
        adminId,
        accountId: input.accountId,
        orderNo: input.orderNo,
        deliveryType: input.deliveryType,
        couponBatchIds: input.couponBatchIds,
        trackingRef: input.trackingRef,
        tradeText: input.tradeText,
        idempotencyKey: input.idempotencyKey ?? requestId,
        requestId,
        traceId,
      });
      if (result.record?.status === 'failed' || result.record?.status === 'unknown') {
        void runtime.notifications.publishEvent({
          adminId,
          accountId: input.accountId,
          eventType: 'delivery.failed',
          severity: 'high',
          dedupeKey: `delivery:failed:${input.accountId}:${input.orderNo}:${result.record.id}`,
          title: `【发货异常】订单 ${input.orderNo} 交付状态：${result.record.status}`,
          bodyMarkdown: `订单 ${input.orderNo} 手动交付未完成（${result.record.status}），原因：${result.record.failureMessage ?? result.record.failureCode ?? '请检查库存或连接状态'}`,
          payload: { accountId: input.accountId, orderNo: input.orderNo, deliveryRecordId: result.record.id, status: result.record.status, ...(runtime.config.publicWebUrl ? { url: `${runtime.config.publicWebUrl}/orders` } : {}) },
        }).catch(() => undefined);
      }
      return result;
    },

    async retryOrderDelivery(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.orderDelivery.retry({
        adminId,
        accountId: input.accountId,
        orderNo: input.orderNo,
        idempotencyKey: input.idempotencyKey ?? requestId,
        requestId,
        traceId,
      });
    },

    async cancelOrderDelivery(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.orderDelivery.cancel({
        adminId,
        accountId: input.accountId,
        orderNo: input.orderNo,
        requestId,
        traceId,
      });
    },

    // ---- Conversations & Auto-Reply ----
    async listConversations(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const result = await runtime.messages.listConversations(adminId, {
        accountId: input.accountId,
        limit: input.limit ?? 30,
        refreshExternal: false,
      });
      return { ...result, items: filterByApiKeyAccounts(authContext, result.items) };
    },

    async listConversationMessages(input) {
      const conversation = await runtime.messages.getConversation(adminId, input.conversationId);
      assertApiKeyAccountAllowed(authContext, conversation.accountId);
      const result = await runtime.messages.listMessages(adminId, input.conversationId, {
        limit: input.limit ?? 30,
        refreshExternal: false,
      });
      return { conversation: { id: conversation.conversationId, accountId: conversation.accountId, buyerDisplayName: conversation.buyerDisplayName, tradeRole: conversation.tradeRole, handlingMode: conversation.handlingMode }, ...result };
    },

    async sendConversationMessage(input) {
      const conversation = await runtime.messages.getConversation(adminId, input.conversationId);
      assertApiKeyAccountAllowed(authContext, conversation.accountId);
      return runtime.xianyuIm.sendText(adminId, conversation.accountId, conversation.conversationId, input.text, input.idempotencyKey ?? requestId, traceId);
    },

    async markConversationRead(input) {
      const conversation = await runtime.messages.getConversation(adminId, input.conversationId);
      assertApiKeyAccountAllowed(authContext, conversation.accountId);
      return runtime.xianyuIm.markConversationRead(adminId, conversation.accountId, conversation.conversationId, requestId, traceId);
    },

    async getAutoReplySettings(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.autoReplyAgentSettings.get(adminId, input.accountId);
    },

    async updateAutoReplySettings(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.autoReplyAgentSettings.update({
        adminId,
        accountId: input.accountId,
        expectedVersion: input.expectedVersion,
        patch: input.patch,
        requestId,
        traceId,
      });
    },

    // ---- Workspace ----
    async startWorkspaceRun(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      let sessionId = input.sessionId;
      if (!sessionId) {
        const session = await runtime.workspace.createSession({
          adminId,
          accountId: input.accountId,
          title: input.title ?? `MCP · ${input.instruction.slice(0, 24)}`,
          instruction: input.instruction,
          requestId,
          traceId,
        });
        sessionId = session.id;
      }
      return runtime.workspace.startRun({
        adminId,
        accountId: input.accountId,
        sessionId,
        instruction: input.instruction,
        requestId,
        traceId,
      });
    },

    async resolveWorkspaceConfirmation(input) {
      const run = await runtime.workspace.getRun({ adminId, runId: input.runId });
      assertApiKeyAccountAllowed(authContext, run.accountId);
      if (input.decision === 'cancel') {
        return runtime.workspace.cancelRun({ adminId, runId: input.runId, expectedVersion: input.expectedVersion, requestId, traceId });
      }
      return runtime.workspace.confirmRun({ adminId, runId: input.runId, expectedVersion: input.expectedVersion, requestId, traceId });
    },

    // ---- Market Intelligence ----
    async marketSearchItems(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.market.searchPreview({
        adminId,
        accountId: input.accountId,
        keyword: input.keyword,
        minPriceMinor: input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined,
        maxPriceMinor: input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined,
        excludeKeywords: input.excludeKeywords,
        limit: input.limit,
      });
    },

    async marketListRules(input) {
      const rawItems = await runtime.market.listRules(adminId, input);
      const items = authContext.restrictedAccountIds
        ? rawItems.filter((rule) => !rule.monitorAccountId || authContext.restrictedAccountIds!.has(rule.monitorAccountId))
        : rawItems;
      return { items };
    },

    async marketUpsertRule(input) {
      if (input.monitorAccountId) assertApiKeyAccountAllowed(authContext, input.monitorAccountId);
      const minPriceMinor = input.minPriceYuan !== undefined ? Math.round(input.minPriceYuan * 100) : undefined;
      const maxPriceMinor = input.maxPriceYuan !== undefined ? Math.round(input.maxPriceYuan * 100) : undefined;
      if (input.ruleId) {
        if (authContext.restrictedAccountIds) {
          const existingRule = await runtime.market.getRule(adminId, input.ruleId);
          if (existingRule?.monitorAccountId) assertApiKeyAccountAllowed(authContext, existingRule.monitorAccountId);
        }
        const rule = await runtime.market.updateRule({
          adminId,
          ruleId: input.ruleId,
          monitorAccountId: input.monitorAccountId,
          name: input.name,
          enabled: input.enabled,
          queryKeyword: input.queryKeyword,
          excludeKeywords: input.excludeKeywords,
          targetItemId: input.targetItemId,
          minPriceMinor,
          maxPriceMinor,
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
          requestId,
          traceId,
        });
        return { rule };
      }
      if (!input.monitorAccountId || !input.name) {
        throw new ServiceError(422, 'VALIDATION_FAILED', '新建规则必须提供 monitorAccountId 与 name');
      }
      const rule = await runtime.market.createRule({
        adminId,
        monitorAccountId: input.monitorAccountId,
        name: input.name,
        ruleType: input.ruleType ?? (input.targetItemId ? 'item_watch' : 'keyword_search'),
        enabled: input.enabled,
        queryKeyword: input.queryKeyword,
        excludeKeywords: input.excludeKeywords,
        targetItemId: input.targetItemId,
        minPriceMinor,
        maxPriceMinor,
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
        requestId,
        traceId,
      });
      return { rule };
    },

    async marketDeleteRule(input) {
      if (authContext.restrictedAccountIds) {
        const existingRule = await runtime.market.getRule(adminId, input.ruleId);
        if (existingRule?.monitorAccountId) assertApiKeyAccountAllowed(authContext, existingRule.monitorAccountId);
      }
      await runtime.market.deleteRule({ adminId, ruleId: input.ruleId, requestId, traceId });
      return { deleted: true };
    },

    async marketRunRuleNow(input) {
      if (authContext.restrictedAccountIds) {
        const existingRule = await runtime.market.getRule(adminId, input.ruleId);
        if (existingRule?.monitorAccountId) assertApiKeyAccountAllowed(authContext, existingRule.monitorAccountId);
      }
      return { summary: await runtime.market.runRuleNow(adminId, input.ruleId, { skipGap: true }) };
    },

    async marketGetItemHistory(input) {
      return runtime.market.getItemPriceHistory(adminId, input.itemIdOrExternalId, input.limit);
    },

    async marketGetBenchmark(input) {
      if (authContext.restrictedAccountIds) {
        const existingRule = await runtime.market.getRule(adminId, input.ruleId);
        if (existingRule?.monitorAccountId) assertApiKeyAccountAllowed(authContext, existingRule.monitorAccountId);
      }
      return runtime.market.getRuleBenchmarks(adminId, input.ruleId);
    },

    async marketListDeals(input) {
      return {
        items: await runtime.market.listDeals(adminId, {
          ruleId: input.ruleId,
          aiStatus: input.aiStatus as import('./market-domain.js').MarketAiEvalStatus | undefined,
          limit: input.limit,
          since: input.since,
        }),
      };
    },

    async marketEvaluateItem(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.market.evaluateExternalItem({
        adminId,
        externalItemId: input.externalItemId,
        accountId: input.accountId,
        customCriteria: input.customCriteria,
      });
    },

    async marketInquireDeal(input) {
      if (input.accountId) {
        assertApiKeyAccountAllowed(authContext, input.accountId);
      } else if (authContext.restrictedAccountIds) {
        const existingDeal = await runtime.market.getDealEvent(adminId, input.dealId);
        const existingRule = existingDeal ? await runtime.market.getRule(adminId, existingDeal.ruleId) : undefined;
        if (existingRule?.monitorAccountId) assertApiKeyAccountAllowed(authContext, existingRule.monitorAccountId);
      }
      return runtime.market.inquireDeal({
        adminId,
        dealId: input.dealId,
        accountId: input.accountId,
        message: input.message,
        triggerSource: 'mcp_hermes',
        requestId,
        traceId,
      });
    },

    async marketConvertDealToDraft(input) {
      assertApiKeyAccountAllowed(authContext, input.targetAccountId);
      const result = await runtime.market.convertDealToProductDraft({
        adminId,
        dealId: input.dealId,
        targetAccountId: input.targetAccountId,
        priceMinor: input.priceYuan !== undefined ? Math.round(input.priceYuan * 100) : undefined,
        title: input.title,
        requestId,
        traceId,
      });
      if (result.product?.id && result.deal?.priceMinor !== undefined) {
        await runtime.opsLedger.upsertProductCostProfile({
          adminId,
          productId: result.product.id,
          purchaseCostMinor: result.deal.priceMinor,
          quantityOnHand: 1,
          acquiredAt: new Date().toISOString(),
          sourceMarketDealId: result.deal.id,
          sourceNote: '低价捡漏转商品草稿自动带入',
          requestId,
          traceId,
        }).catch(() => undefined);
      }
      return { ...result, product: toProductView(result.product) };
    },

    async marketListInquiries(input) {
      const items = await runtime.market.listInquireLogs(adminId, {
        ruleId: input.ruleId,
        dealEventId: input.dealEventId,
        limit: input.limit,
      });
      return { items: filterByApiKeyAccounts(authContext, items) };
    },

    // ---- Ops Center ----
    async opsListBuyerRisk(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const rawItems = await runtime.opsRiskPricing.listBuyerRisk(adminId, {
        accountId: input.accountId,
        riskLevel: input.riskLevel as import('./ops-domain.js').BuyerRiskLevel | undefined,
        q: input.q,
        limit: input.limit,
      });
      const items = authContext.restrictedAccountIds
        ? rawItems.filter((entry) => !entry.accountId || authContext.restrictedAccountIds!.has(entry.accountId))
        : rawItems;
      return { items };
    },

    async opsUpsertBuyerRisk(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const entry = await runtime.opsRiskPricing.upsertBuyerRisk({
        adminId,
        accountId: input.accountId,
        buyerRef: input.buyerRef,
        buyerNickname: input.buyerNickname,
        riskLevel: input.riskLevel,
        blockAutoDelivery: input.blockAutoDelivery,
        forceHandoff: input.forceHandoff,
        reason: input.reason,
        tags: input.tags,
        source: 'mcp',
        requestId,
        traceId,
      });
      return { entry };
    },

    async opsDeleteBuyerRisk(input) {
      if (authContext.restrictedAccountIds) {
        const existing = await runtime.opsRiskPricing.getBuyerRiskEntry(adminId, input.entryId);
        if (existing?.accountId) assertApiKeyAccountAllowed(authContext, existing.accountId);
      }
      return runtime.opsRiskPricing.deleteBuyerRisk(adminId, input.entryId, requestId, traceId);
    },

    async opsGetProductPricing(input) {
      const policy = await runtime.opsRiskPricing.getProductPricingPolicy(adminId, input.productId);
      assertApiKeyAccountAllowed(authContext, policy.accountId);
      return { policy };
    },

    async opsSetProductPricing(input) {
      const existing = await runtime.store.getProduct(adminId, input.productId);
      if (existing) assertApiKeyAccountAllowed(authContext, existing.accountId);
      const policy = await runtime.opsRiskPricing.upsertProductPricingPolicy({
        adminId,
        productId: input.productId,
        goodsKind: input.goodsKind,
        firstOfferFloorMinor: input.firstOfferFloorYuan === null ? null : input.firstOfferFloorYuan === undefined ? undefined : Math.round(input.firstOfferFloorYuan * 100),
        hardFloorMinor: input.hardFloorYuan === null ? null : input.hardFloorYuan === undefined ? undefined : Math.round(input.hardFloorYuan * 100),
        freeShippingFloorMinor: input.freeShippingFloorYuan === null ? null : input.freeShippingFloorYuan === undefined ? undefined : Math.round(input.freeShippingFloorYuan * 100),
        agingRelaxEnabled: input.agingRelaxEnabled,
        agingDaysThreshold: input.agingDaysThreshold,
        agingExtraDiscountMinor: input.agingExtraDiscountYuan === undefined ? undefined : Math.round(input.agingExtraDiscountYuan * 100),
        linkedMarketRuleId: input.linkedMarketRuleId,
        negotiationNotes: input.negotiationNotes,
        requestId,
        traceId,
      });
      return { policy };
    },

    async opsGetBusinessSummary(input) {
      for (const id of input.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
      return runtime.opsDigest.previewDigest({
        adminId,
        accountIds: input.accountIds ?? (authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined),
        windowHours: input.windowHours,
        staleDaysThreshold: input.staleDaysThreshold,
        lowStockThreshold: input.lowStockThreshold,
      });
    },

    async opsSendDigestNow(input) {
      if (input.scheduleId && authContext.restrictedAccountIds) {
        const existingSchedule = await runtime.opsDigest.getSchedule(adminId, input.scheduleId);
        for (const id of existingSchedule?.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
      }
      const run = await runtime.opsDigest.sendDigestNow({
        adminId,
        scheduleId: input.scheduleId,
        accountIds: authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined,
        windowHours: input.windowHours,
        requestId,
        traceId,
      });
      return { run };
    },

    async opsListDigestSchedules() {
      return { items: await runtime.opsDigest.listSchedules(adminId) };
    },

    async opsUpsertDigestSchedule(input) {
      for (const id of input.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
      if (input.scheduleId) {
        if (authContext.restrictedAccountIds) {
          const existingSchedule = await runtime.opsDigest.getSchedule(adminId, input.scheduleId);
          for (const id of existingSchedule?.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
        }
        const schedule = await runtime.opsDigest.updateSchedule({
          adminId,
          scheduleId: input.scheduleId,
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
          requestId,
          traceId,
        });
        return { schedule };
      }
      if (!input.name?.trim()) {
        throw new ServiceError(422, 'VALIDATION_FAILED', '新建定时经营日报日程必须提供 name');
      }
      const schedule = await runtime.opsDigest.createSchedule({
        adminId,
        name: input.name,
        enabled: input.enabled,
        cadence: input.cadence,
        sendHour: input.sendHour,
        sendMinute: input.sendMinute,
        weekday: input.weekday ?? undefined,
        timezone: input.timezone,
        accountIds: input.accountIds ?? (authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined),
        staleDaysThreshold: input.staleDaysThreshold,
        lowStockThreshold: input.lowStockThreshold,
        requestId,
        traceId,
      });
      return { schedule };
    },

    async opsDeleteDigestSchedule(input) {
      if (authContext.restrictedAccountIds) {
        const existingSchedule = await runtime.opsDigest.getSchedule(adminId, input.scheduleId);
        for (const id of existingSchedule?.accountIds ?? []) assertApiKeyAccountAllowed(authContext, id);
      }
      return runtime.opsDigest.deleteSchedule(adminId, input.scheduleId, requestId, traceId);
    },

    async opsListDigestRuns(input) {
      return { items: await runtime.opsDigest.listDigestRuns(adminId, input.limit ?? 20) };
    },

    async opsCheckCouponStock(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const items = await runtime.opsDigest.listCouponStockStatuses(adminId, {
        accountIds: input.accountId ? [input.accountId] : (authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined),
      });
      return { items };
    },

    async opsGetProfitSummary(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return {
        summary: await runtime.opsLedger.getProfitSummary({
          adminId,
          ...input,
          accountIds: !input.accountId && authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined,
        }),
      };
    },

    async opsGetInventoryAging(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return {
        aging: await runtime.opsLedger.getInventoryAging(
          adminId,
          input.accountId,
          undefined,
          !input.accountId && authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined,
        ),
      };
    },

    async opsUpdateOrderCost(input) {
      const entry = await runtime.opsLedger.patchOrderLedger({
        adminId,
        orderId: input.orderId,
        allowedAccountIds: authContext.restrictedAccountIds,
        goodsKind: input.goodsKind,
        refundMinor: input.refundYuan === undefined ? undefined : Math.round(input.refundYuan * 100),
        itemCostMinor: input.itemCostYuan === undefined ? undefined : Math.round(input.itemCostYuan * 100),
        shippingCostMinor: input.shippingCostYuan === undefined ? undefined : Math.round(input.shippingCostYuan * 100),
        extraCostMinor: input.extraCostYuan === undefined ? undefined : Math.round(input.extraCostYuan * 100),
        platformFeeMinor: input.platformFeeYuan === undefined ? undefined : Math.round(input.platformFeeYuan * 100),
        note: input.note,
        requestId,
        traceId,
      });
      return { entry };
    },

    async opsGetLedgerSettings() {
      return { settings: await runtime.opsLedger.getSettings(adminId) };
    },

    async opsUpdateLedgerSettings(input) {
      const settings = await runtime.opsLedger.updateSettings({
        adminId,
        platformFeeBps: input.platformFeeBps,
        defaultPhysicalShippingMinor: input.defaultPhysicalShippingYuan === undefined ? undefined : Math.round(input.defaultPhysicalShippingYuan * 100),
        requestId,
        traceId,
      });
      return { settings };
    },

    async opsRecomputeLedger(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.opsLedger.recomputeOrders(adminId, {
        accountId: input.accountId,
        accountIds: !input.accountId && authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined,
        forceOverride: input.forceOverride === true,
      });
    },

    async opsGetGrowthPolicy(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      return { policy: await runtime.opsGrowth.getPolicy(adminId, input.accountId) };
    },

    async opsUpdateGrowthPolicy(input) {
      assertApiKeyAccountAllowed(authContext, input.accountId);
      const policy = await runtime.opsGrowth.upsertPolicy({
        adminId,
        accountId: input.accountId,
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
        requestId,
        traceId,
      });
      return { policy };
    },

    async opsListStaleListings(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      return runtime.opsGrowth.scanDiagnostics({
        adminId,
        accountId: input.accountId,
        accountIds: !input.accountId && authContext.restrictedAccountIds ? [...authContext.restrictedAccountIds] : undefined,
        enqueueSuggestions: input.enqueueSuggestions === true,
      });
    },

    async opsListGrowthJobs(input) {
      if (input.accountId) assertApiKeyAccountAllowed(authContext, input.accountId);
      const items = await runtime.opsGrowth.listJobs(adminId, {
        accountId: input.accountId,
        status: input.status,
        actionKind: input.actionKind,
        limit: input.limit,
      });
      return { items: filterByApiKeyAccounts(authContext, items) };
    },

    async opsApproveListingAction(input) {
      if (authContext.restrictedAccountIds) {
        const target = await runtime.opsGrowth.getJob(adminId, input.jobId);
        if (target) assertApiKeyAccountAllowed(authContext, target.accountId);
      }
      const job = await runtime.opsGrowth.approveJob({ adminId, jobId: input.jobId, requestId, traceId });
      return { job };
    },

    async opsRejectListingAction(input) {
      if (authContext.restrictedAccountIds) {
        const target = await runtime.opsGrowth.getJob(adminId, input.jobId);
        if (target) assertApiKeyAccountAllowed(authContext, target.accountId);
      }
      const job = await runtime.opsGrowth.rejectJob(adminId, input.jobId, requestId, traceId);
      return { job };
    },

    async opsPolishListing(input) {
      const prod = await runtime.store.getProduct(adminId, input.productId);
      if (prod) assertApiKeyAccountAllowed(authContext, prod.accountId);
      const job = await runtime.opsGrowth.polishProductNow({
        adminId,
        productId: input.productId,
        dryRun: input.dryRun,
        requestId,
        traceId,
      });
      return { job };
    },
  };
}
