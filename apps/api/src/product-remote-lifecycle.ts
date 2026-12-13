import type { ProductPatch, ProductRecord, Store } from './domain.js';
import type { OpsRiskAndPricingService } from './ops-service.js';
import { ServiceError } from './services.js';
import type { ListingOpResult, RemoteItemEditPatch, RemoteItemEditSummary, RemotePostageMode, XianyuListingOpsPort } from './xianyu-listing-ops.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_ORDER_STATUSES = new Set(['completed', 'closed', 'cancelled', 'refunded']);
const ACTIVE_AFTER_SALES_STATUSES = new Set(['requested', 'refunding', 'in_progress', 'disputed']);

export interface RemoteLifecycleAuditFn {
  (input: {
    actorId: string;
    action: string;
    targetRef?: string;
    requestId: string;
    traceId: string;
    payload: unknown;
    accountId?: string;
  }): Promise<string>;
}

export interface RemoteEditInput {
  adminId: string;
  productId: string;
  title?: unknown;
  description?: unknown;
  priceMinor?: unknown;
  originalPriceMinor?: unknown;
  postageMode?: unknown;
  postageMinor?: unknown;
  allowBelowHardFloor?: unknown;
  requestId: string;
  traceId: string;
}

export interface RemoteProductActionResult {
  action: 'downshelf' | 'remote_edit' | 'reshelf' | 'remote_delete';
  itemId: string;
  product: ProductRecord;
  appliedFields?: string[];
  remoteResult: ListingOpResult;
}

function parseOptionalTitle(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new ServiceError(422, 'VALIDATION_FAILED', 'title must be a string');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200) throw new ServiceError(422, 'VALIDATION_FAILED', 'title must be between 1 and 200 characters');
  return trimmed;
}

function parseOptionalDescription(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new ServiceError(422, 'VALIDATION_FAILED', 'description must be a string');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 5000) throw new ServiceError(422, 'VALIDATION_FAILED', 'description must be between 1 and 5000 characters');
  return trimmed;
}

function parseOptionalMinor(value: unknown, field: string, minValue: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num < minValue || num > 100_000_000) {
    throw new ServiceError(422, 'VALIDATION_FAILED', `${field} must be an integer >= ${minValue}`);
  }
  return num;
}

function parseOptionalPostageMode(value: unknown): RemotePostageMode | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === 'free' || value === 'fixed' || value === 'buyer_pays_on_delivery') return value;
  throw new ServiceError(422, 'VALIDATION_FAILED', 'postageMode must be free, fixed, or buyer_pays_on_delivery');
}

function mapRemoteFailure(result: ListingOpResult, fallbackMessage: string): ServiceError {
  if (result.riskTriggered) {
    return new ServiceError(429, 'XIANYU_RISK_REQUIRED', result.message || '账号触发闲鱼安全验证或风控限制，请先前往账号页处理', {
      remoteCode: result.errorCode,
    });
  }
  if (result.unsupportedOnWeb) {
    return new ServiceError(502, 'XIANYU_API_UNSUPPORTED', result.message || '闲鱼 Web 端暂不支持该远端接口，请检查接口配置或在闲鱼 App 操作', {
      remoteCode: result.errorCode,
    });
  }
  const code = result.errorCode ?? 'XIANYU_REMOTE_OP_FAILED';
  const statusCode = /SESSION_EXPIRED|LOGIN_REQUIRED|ACCOUNT_EXPIRED|UNAUTHENTICATED/i.test(code) ? 409 : 502;
  return new ServiceError(statusCode, code, result.message || fallbackMessage, {
    remoteCode: result.errorCode,
  });
}

export class ProductRemoteLifecycleService {
  constructor(
    private readonly store: Store,
    private readonly listingOps: XianyuListingOpsPort,
    private readonly opsRiskPricing: OpsRiskAndPricingService | undefined,
    private readonly audit: RemoteLifecycleAuditFn,
  ) {}

  private async requireRemoteProduct(adminId: string, productId: string): Promise<{ product: ProductRecord; itemId: string }> {
    if (!UUID_RE.test(productId)) throw new ServiceError(404, 'NOT_FOUND', 'product not found');
    const product = await this.store.getProduct(adminId, productId);
    if (!product) throw new ServiceError(404, 'NOT_FOUND', 'product not found');
    const itemId = product.externalProductRef?.trim();
    if (!itemId) {
      throw new ServiceError(409, 'PRODUCT_NOT_PUBLISHED', '该商品尚未绑定闲鱼线上商品 ID（属于本地草稿），无法执行远端闲鱼操作');
    }
    return { product, itemId };
  }

  private parseEditPatch(input: RemoteEditInput): RemoteItemEditPatch {
    const title = parseOptionalTitle(input.title);
    const description = parseOptionalDescription(input.description);
    const priceMinor = parseOptionalMinor(input.priceMinor, 'priceMinor', 1);
    const originalPriceMinor = parseOptionalMinor(input.originalPriceMinor, 'originalPriceMinor', 0);
    const postageMode = parseOptionalPostageMode(input.postageMode);
    const postageMinor = parseOptionalMinor(input.postageMinor, 'postageMinor', 0);
    if (postageMode === 'fixed' && (postageMinor === undefined || postageMinor <= 0)) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'fixed postageMode requires postageMinor > 0');
    }
    const patch: RemoteItemEditPatch = {};
    if (title !== undefined) patch.title = title;
    if (description !== undefined) patch.description = description;
    if (priceMinor !== undefined) patch.priceMinor = priceMinor;
    if (originalPriceMinor !== undefined) patch.originalPriceMinor = originalPriceMinor;
    if (postageMode !== undefined) patch.postageMode = postageMode;
    if (postageMinor !== undefined) patch.postageMinor = postageMinor;
    return patch;
  }

  private async assertHardFloorGuard(adminId: string, productId: string, priceMinor: number | undefined, allowBelowHardFloor: unknown): Promise<void> {
    if (priceMinor === undefined || allowBelowHardFloor === true || !this.opsRiskPricing) return;
    const pricing = await this.opsRiskPricing.getProductPricingPolicy(adminId, productId);
    const effectiveFloor = pricing.effectiveHardFloorMinor;
    if (effectiveFloor !== undefined && effectiveFloor > 0 && priceMinor < effectiveFloor) {
      throw new ServiceError(
        409,
        'PRICE_BELOW_HARD_FLOOR',
        `目标售价 ¥${(priceMinor / 100).toFixed(2)} 低于该商品绝对底价红线 ¥${(effectiveFloor / 100).toFixed(2)}，已拒绝远端调价（如需强行低于底价请先调低底价或显式传 allowBelowHardFloor=true）`,
        { targetPriceMinor: priceMinor, effectiveHardFloorMinor: effectiveFloor },
      );
    }
  }

  private async syncLocalProduct(adminId: string, product: ProductRecord, patch: ProductPatch): Promise<ProductRecord> {
    if (Object.keys(patch).length === 0) return product;
    try {
      const updated = await this.store.updateProduct({
        adminId,
        productId: product.id,
        expectedConfigVersion: product.configVersion,
        patch,
      });
      if (updated) return updated;
    } catch {
      const latest = await this.store.getProduct(adminId, product.id);
      if (latest) {
        const retried = await this.store.updateProduct({
          adminId,
          productId: latest.id,
          expectedConfigVersion: latest.configVersion,
          patch,
        }).catch(() => undefined);
        if (retried) return retried;
      }
    }
    return (await this.store.getProduct(adminId, product.id)) ?? product;
  }

  async getRemoteEditDetail(input: { adminId: string; productId: string; requestId: string; traceId: string }): Promise<{
    product: ProductRecord;
    itemId: string;
    remoteDetail: RemoteItemEditSummary;
  }> {
    const { product, itemId } = await this.requireRemoteProduct(input.adminId, input.productId);
    if (!this.listingOps.fetchItemEditDetail) {
      throw new ServiceError(501, 'REMOTE_LIFECYCLE_UNSUPPORTED', '当前闲鱼适配器不支持拉取远端可编辑详情');
    }
    const result = await this.listingOps.fetchItemEditDetail({
      adminId: input.adminId,
      accountId: product.accountId,
      externalItemId: itemId,
    });
    if (!result.success || !result.summary) {
      throw mapRemoteFailure(result, '拉取闲鱼远端可编辑详情失败');
    }
    return { product, itemId, remoteDetail: result.summary };
  }

  async downshelf(input: { adminId: string; productId: string; reason?: string; requestId: string; traceId: string }): Promise<RemoteProductActionResult> {
    const { product, itemId } = await this.requireRemoteProduct(input.adminId, input.productId);
    if (!this.listingOps.downshelfItem) {
      throw new ServiceError(501, 'REMOTE_LIFECYCLE_UNSUPPORTED', '当前闲鱼适配器不支持远端下架');
    }
    const remoteResult = await this.listingOps.downshelfItem({
      adminId: input.adminId,
      accountId: product.accountId,
      externalItemId: itemId,
    });
    if (!remoteResult.success) {
      throw mapRemoteFailure(remoteResult, '闲鱼商品远端下架失败');
    }
    const updated = await this.syncLocalProduct(input.adminId, product, { status: 'archived' });
    await this.audit({
      actorId: input.adminId,
      action: 'product.downshelved',
      targetRef: product.id,
      requestId: input.requestId,
      traceId: input.traceId,
      accountId: product.accountId,
      payload: {
        itemId,
        previousStatus: product.status,
        newStatus: updated.status,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
    return { action: 'downshelf', itemId, product: updated, remoteResult };
  }

  async remoteEdit(input: RemoteEditInput): Promise<RemoteProductActionResult> {
    const { product, itemId } = await this.requireRemoteProduct(input.adminId, input.productId);
    if (!this.listingOps.editRemoteItem) {
      throw new ServiceError(501, 'REMOTE_LIFECYCLE_UNSUPPORTED', '当前闲鱼适配器不支持远端编辑');
    }
    const patch = this.parseEditPatch(input);
    const appliedFields = Object.keys(patch);
    if (appliedFields.length === 0) {
      throw new ServiceError(422, 'VALIDATION_FAILED', 'at least one remote editable field (title, description, priceMinor, originalPriceMinor, postageMode, postageMinor) is required');
    }
    await this.assertHardFloorGuard(input.adminId, product.id, patch.priceMinor, input.allowBelowHardFloor);

    const remoteResult = await this.listingOps.editRemoteItem({
      adminId: input.adminId,
      accountId: product.accountId,
      externalItemId: itemId,
      patch,
    });
    if (!remoteResult.success) {
      throw mapRemoteFailure(remoteResult, '闲鱼商品远端修改失败');
    }

    const localPatch: ProductPatch = {};
    if (patch.title !== undefined) localPatch.title = patch.title;
    if (patch.description !== undefined) localPatch.description = patch.description;
    if (patch.priceMinor !== undefined) localPatch.priceMinor = patch.priceMinor;
    const updated = await this.syncLocalProduct(input.adminId, product, localPatch);

    await this.audit({
      actorId: input.adminId,
      action: 'product.remote_edited',
      targetRef: product.id,
      requestId: input.requestId,
      traceId: input.traceId,
      accountId: product.accountId,
      payload: {
        itemId,
        appliedFields,
        ...(patch.priceMinor !== undefined ? { priceMinor: patch.priceMinor } : {}),
      },
    });
    return { action: 'remote_edit', itemId, product: updated, appliedFields, remoteResult };
  }

  async reshelf(input: RemoteEditInput): Promise<RemoteProductActionResult> {
    const { product, itemId } = await this.requireRemoteProduct(input.adminId, input.productId);
    if (!this.listingOps.reshelfItem) {
      throw new ServiceError(501, 'REMOTE_LIFECYCLE_UNSUPPORTED', '当前闲鱼适配器不支持远端重新上架');
    }
    const patch = this.parseEditPatch(input);
    await this.assertHardFloorGuard(input.adminId, product.id, patch.priceMinor, input.allowBelowHardFloor);

    const remoteResult = await this.listingOps.reshelfItem({
      adminId: input.adminId,
      accountId: product.accountId,
      externalItemId: itemId,
      patch,
    });
    if (!remoteResult.success) {
      throw mapRemoteFailure(remoteResult, '闲鱼商品重新上架失败');
    }

    const localPatch: ProductPatch = { status: 'published' };
    if (patch.title !== undefined) localPatch.title = patch.title;
    if (patch.description !== undefined) localPatch.description = patch.description;
    if (patch.priceMinor !== undefined) localPatch.priceMinor = patch.priceMinor;
    const updated = await this.syncLocalProduct(input.adminId, product, localPatch);

    await this.audit({
      actorId: input.adminId,
      action: 'product.reshelved',
      targetRef: product.id,
      requestId: input.requestId,
      traceId: input.traceId,
      accountId: product.accountId,
      payload: {
        itemId,
        previousStatus: product.status,
        newStatus: updated.status,
        appliedFields: Object.keys(patch),
      },
    });
    return { action: 'reshelf', itemId, product: updated, appliedFields: Object.keys(patch), remoteResult };
  }

  async remoteDelete(input: { adminId: string; productId: string; reason?: string; requestId: string; traceId: string }): Promise<RemoteProductActionResult> {
    const { product, itemId } = await this.requireRemoteProduct(input.adminId, input.productId);
    if (!this.listingOps.deleteRemoteItem) {
      throw new ServiceError(501, 'REMOTE_LIFECYCLE_UNSUPPORTED', '当前闲鱼适配器不支持删除线上商品');
    }
    // Protect active/in-flight orders (and completed orders with active after-sales/refunds) across all pages.
    let page = 1;
    let totalPages = 1;
    let hasActiveOrder = false;
    while (page <= totalPages && !hasActiveOrder) {
      const orders = await this.store.listOrders(input.adminId, { accountId: product.accountId, page, pageSize: 100 });
      totalPages = Math.max(1, orders.totalPages);
      hasActiveOrder = orders.items.some((order) => {
        if (order.productId !== product.id && order.itemId !== itemId) return false;
        if (!TERMINAL_ORDER_STATUSES.has(order.orderStatus)) return true;
        if (order.afterSalesStatus && ACTIVE_AFTER_SALES_STATUSES.has(order.afterSalesStatus)) return true;
        return false;
      });
      page += 1;
    }
    if (hasActiveOrder) {
      throw new ServiceError(409, 'PRODUCT_HAS_ACTIVE_ORDERS', '该商品存在进行中的未完结订单或售后退款流程，禁止删除闲鱼线上链接（可先下架停售）');
    }

    const remoteResult = await this.listingOps.deleteRemoteItem({
      adminId: input.adminId,
      accountId: product.accountId,
      externalItemId: itemId,
    });
    if (!remoteResult.success) {
      throw mapRemoteFailure(remoteResult, '闲鱼线上商品删除失败');
    }

    const updated = await this.syncLocalProduct(input.adminId, product, { status: 'archived' });
    await this.audit({
      actorId: input.adminId,
      action: 'product.remote_deleted',
      targetRef: product.id,
      requestId: input.requestId,
      traceId: input.traceId,
      accountId: product.accountId,
      payload: {
        itemId,
        previousStatus: product.status,
        newStatus: updated.status,
        ...(input.reason ? { reason: input.reason } : {}),
      },
    });
    return { action: 'remote_delete', itemId, product: updated, remoteResult };
  }
}
