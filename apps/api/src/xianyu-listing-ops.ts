import crypto from 'node:crypto';
import type { XianyuMtopClient } from './xianyu-mtop.js';
import { isRiskSignal } from './xianyu-market-search.js';

export type RemotePostageMode = 'free' | 'fixed' | 'buyer_pays_on_delivery';

export interface ListingOpExecutionResult {
  success: boolean;
  riskTriggered: boolean;
  unsupportedOnWeb?: boolean;
  alreadyPolished?: boolean;
  errorCode?: string;
  message?: string;
  raw?: unknown;
}

export type ListingOpResult = ListingOpExecutionResult;

export interface RemoteItemEditSummary {
  itemId: string;
  title: string;
  description: string;
  priceMinor?: number;
  originalPriceMinor?: number;
  postageMode: RemotePostageMode;
  postageMinor: number;
  categoryId?: string;
  categoryName?: string;
  imageUrls: string[];
}

export interface RemoteItemEditDetailResult extends ListingOpExecutionResult {
  summary?: RemoteItemEditSummary;
  rawEditDetail?: Record<string, unknown>;
}

export interface RemoteItemEditPatch {
  title?: string;
  description?: string;
  priceMinor?: number;
  originalPriceMinor?: number;
  postageMode?: RemotePostageMode;
  postageMinor?: number;
}

export interface XianyuListingOpsPort {
  polishItem(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult>;
  updateItemPrice(input: { adminId: string; accountId: string; externalItemId: string; targetPriceMinor: number }): Promise<ListingOpExecutionResult>;
  downshelfItem?(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult>;
  fetchItemEditDetail?(input: { adminId: string; accountId: string; externalItemId: string }): Promise<RemoteItemEditDetailResult>;
  editRemoteItem?(input: { adminId: string; accountId: string; externalItemId: string; patch: RemoteItemEditPatch }): Promise<ListingOpExecutionResult>;
  reshelfItem?(input: { adminId: string; accountId: string; externalItemId: string; patch?: RemoteItemEditPatch }): Promise<ListingOpExecutionResult>;
  deleteRemoteItem?(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult>;
}

const UNSUPPORTED_API_RE = /API_NOT_FOUND|FAIL_SYS_API_NOT_FOUND|FAIL_SYS_API_NOT_FOUNDED|FAIL_BIZ_UNSUPPORTED|NO_SUCH_API|NOT_SUPPORT/i;
const ALREADY_POLISHED_RE = /IDLEITEM_POLISH_AGAIN|POLISH_AGAIN|已经擦亮|今日已擦亮|每天仅可擦亮/i;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toBool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

function parseMinor(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value.trim());
    if (Number.isFinite(num) && num >= 0) return Math.round(num);
  }
  return undefined;
}

function mapMtopOutcome(
  result: { success: boolean; errorCode?: string; message?: string; response?: Record<string, unknown> },
  options: { treatAlreadyPolishedAsSuccess?: boolean; defaultErrorCode?: string; defaultMessage?: string } = {},
): ListingOpExecutionResult {
  const response = asRecord(result.response);
  const data = asRecord(response.data);

  if (result.success) {
    if (data.success === false) {
      const code = String(data.errorCode ?? data.code ?? options.defaultErrorCode ?? 'XIANYU_LISTING_OP_REJECTED');
      const message = String(data.errorMsg ?? data.errMsg ?? data.message ?? options.defaultMessage ?? '闲鱼接口返回失败');
      if (options.treatAlreadyPolishedAsSuccess && ALREADY_POLISHED_RE.test(`${code} ${message}`)) {
        return { success: true, riskTriggered: false, alreadyPolished: true, message, raw: result.response };
      }
      return {
        success: false,
        riskTriggered: isRiskSignal(code, message),
        unsupportedOnWeb: UNSUPPORTED_API_RE.test(`${code} ${message}`),
        errorCode: code,
        message,
        raw: result.response,
      };
    }
    return { success: true, riskTriggered: false, raw: result.response };
  }

  const combined = `${result.errorCode ?? ''} ${result.message ?? ''}`;
  if (options.treatAlreadyPolishedAsSuccess && ALREADY_POLISHED_RE.test(combined)) {
    return {
      success: true,
      riskTriggered: false,
      alreadyPolished: true,
      message: result.message ?? '该商品今日已擦亮',
      raw: result.response,
    };
  }
  if (UNSUPPORTED_API_RE.test(combined)) {
    return {
      success: false,
      riskTriggered: false,
      unsupportedOnWeb: true,
      errorCode: 'LISTING_OP_UNSUPPORTED_ON_WEB',
      message: '当前闲鱼 Web MTOP 未开放该接口，已保留诊断建议与直达编辑链接供人工一键处理',
      raw: result.response,
    };
  }
  return {
    success: false,
    riskTriggered: isRiskSignal(result.errorCode, result.message),
    errorCode: result.errorCode ?? options.defaultErrorCode ?? 'XIANYU_LISTING_OP_FAILED',
    message: result.message ?? options.defaultMessage ?? '闲鱼商品操作失败',
    raw: result.response,
  };
}

export function summarizeRemoteEditDetail(externalItemId: string, rawEditDetail: Record<string, unknown>): RemoteItemEditSummary {
  const itemTextDTO = asRecord(rawEditDetail.itemTextDTO);
  const itemPriceDTO = asRecord(rawEditDetail.itemPriceDTO);
  const itemPostFeeDTO = asRecord(rawEditDetail.itemPostFeeDTO);
  const itemCatDTO = asRecord(rawEditDetail.itemCatDTO);
  const images = Array.isArray(rawEditDetail.imageInfoDOList) ? rawEditDetail.imageInfoDOList : [];
  const imageUrls = images
    .map((entry) => {
      const item = asRecord(entry);
      return typeof item.url === 'string' ? item.url.trim() : '';
    })
    .filter(Boolean);

  const canFreeShipping = toBool(itemPostFeeDTO.canFreeShipping, false);
  const onlyTakeSelf = toBool(itemPostFeeDTO.onlyTakeSelf, false);
  const postPriceMinor = parseMinor(itemPostFeeDTO.postPriceInCent) ?? 0;
  let postageMode: RemotePostageMode = 'free';
  if (canFreeShipping) {
    postageMode = 'free';
  } else if (postPriceMinor > 0) {
    postageMode = 'fixed';
  } else if (!onlyTakeSelf) {
    postageMode = 'buyer_pays_on_delivery';
  }

  const title = typeof itemTextDTO.title === 'string' ? itemTextDTO.title : '';
  const description = typeof itemTextDTO.desc === 'string' ? itemTextDTO.desc : '';
  const priceMinor = parseMinor(itemPriceDTO.priceInCent);
  const originalPriceMinor = parseMinor(itemPriceDTO.origPriceInCent);
  const categoryId = itemCatDTO.catId !== undefined && itemCatDTO.catId !== null ? String(itemCatDTO.catId) : undefined;
  const categoryName = typeof itemCatDTO.catName === 'string' && itemCatDTO.catName.trim() ? itemCatDTO.catName.trim() : undefined;

  return {
    itemId: externalItemId,
    title,
    description,
    ...(priceMinor !== undefined ? { priceMinor } : {}),
    ...(originalPriceMinor !== undefined ? { originalPriceMinor } : {}),
    postageMode,
    postageMinor: postPriceMinor,
    ...(categoryId ? { categoryId } : {}),
    ...(categoryName ? { categoryName } : {}),
    imageUrls,
  };
}

/**
 * Build the payload for `mtop.idle.pc.idleitem.edit` v1.0 by preserving required
 * DTOs returned by `mtop.idle.pc.idleitem.editDetail` and overlaying explicit edits.
 * Verified against Goofish PC publish/edit/reshelf flow.
 */
export function buildRemoteEditPayload(
  rawEditDetail: Record<string, unknown>,
  externalItemId: string,
  patch: RemoteItemEditPatch = {},
  options: { uniqueCode?: string } = {},
): Record<string, unknown> {
  const cloned = JSON.parse(JSON.stringify(rawEditDetail ?? {})) as Record<string, unknown>;
  const itemTextDTO = asRecord(cloned.itemTextDTO);
  const itemPriceDTO = asRecord(cloned.itemPriceDTO);
  const itemPostFeeDTO = asRecord(cloned.itemPostFeeDTO);

  const normalizedPostFee: Record<string, unknown> = {
    ...itemPostFeeDTO,
    canFreeShipping: toBool(itemPostFeeDTO.canFreeShipping, false),
    supportFreight: toBool(itemPostFeeDTO.supportFreight, false),
    onlyTakeSelf: toBool(itemPostFeeDTO.onlyTakeSelf, false),
  };

  if (patch.title !== undefined) {
    itemTextDTO.title = patch.title;
  }
  if (patch.description !== undefined) {
    itemTextDTO.desc = patch.description;
  }
  if (patch.priceMinor !== undefined) {
    itemPriceDTO.priceInCent = String(Math.max(1, Math.trunc(patch.priceMinor)));
  }
  if (patch.originalPriceMinor !== undefined) {
    itemPriceDTO.origPriceInCent = String(Math.max(0, Math.trunc(patch.originalPriceMinor)));
  }
  if (patch.postageMode !== undefined) {
    if (patch.postageMode === 'free') {
      normalizedPostFee.canFreeShipping = true;
      normalizedPostFee.onlyTakeSelf = false;
      normalizedPostFee.postPriceInCent = '0';
    } else if (patch.postageMode === 'fixed') {
      normalizedPostFee.canFreeShipping = false;
      normalizedPostFee.onlyTakeSelf = false;
      normalizedPostFee.postPriceInCent = String(Math.max(0, Math.trunc(patch.postageMinor ?? 0)));
    } else {
      normalizedPostFee.canFreeShipping = false;
      normalizedPostFee.onlyTakeSelf = false;
      normalizedPostFee.supportFreight = true;
      normalizedPostFee.postPriceInCent = '0';
    }
  } else if (patch.postageMinor !== undefined) {
    normalizedPostFee.postPriceInCent = String(Math.max(0, Math.trunc(patch.postageMinor)));
  }

  const normalizedProtocols = Array.isArray(cloned.userRightsProtocols)
    ? cloned.userRightsProtocols.map((entry) => {
        const rec = asRecord(entry);
        return { ...rec, enable: toBool(rec.enable, false) };
      })
    : [];

  const payload: Record<string, unknown> = {
    sourceId: externalItemId,
    bizcode: typeof cloned.bizcode === 'string' && cloned.bizcode ? cloned.bizcode : 'pcMainPublish',
    publishScene: typeof cloned.publishScene === 'string' && cloned.publishScene ? cloned.publishScene : 'pcMainPublish',
    uniqueCode: options.uniqueCode ?? crypto.randomUUID().replace(/-/g, ''),
    freebies: toBool(cloned.freebies, false),
    itemType: typeof cloned.itemType === 'string' && cloned.itemType ? cloned.itemType : 'b',
    itemTextDTO,
    itemPriceDTO,
    itemPostFeeDTO: normalizedPostFee,
    itemAddrDTO: asRecord(cloned.itemAddrDTO),
    itemCatDTO: asRecord(cloned.itemCatDTO),
    imageInfoDOList: Array.isArray(cloned.imageInfoDOList) ? cloned.imageInfoDOList : [],
    itemProperties: Array.isArray(cloned.itemProperties) ? cloned.itemProperties : [],
    itemSkuList: Array.isArray(cloned.itemSkuList) ? cloned.itemSkuList : [],
    itemLabelExtList: Array.isArray(cloned.itemLabelExtList) ? cloned.itemLabelExtList : [],
    userRightsProtocols: normalizedProtocols,
  };

  for (const passthroughKey of ['asyncSecurityInfo', 'baseParams', 'itemExtraDTO', 'itemQuantityDTO', 'itemTradeDTO', 'multiQuantityDTO', 'videoInfoDOList']) {
    if (cloned[passthroughKey] !== undefined) {
      payload[passthroughKey] = cloned[passthroughKey];
    }
  }

  return payload;
}

export class XianyuListingOpsAdapter implements XianyuListingOpsPort {
  private readonly polishApi: string;
  private readonly polishVersion: string;
  private readonly repriceApi: string;
  private readonly repriceVersion: string;
  private readonly downshelfApi: string;
  private readonly downshelfVersion: string;
  private readonly editDetailApi: string;
  private readonly editDetailVersion: string;
  private readonly editApi: string;
  private readonly editVersion: string;
  private readonly deleteApi: string;
  private readonly deleteVersion: string;

  constructor(
    private readonly mtop: XianyuMtopClient,
    options: {
      polishApi?: string;
      polishVersion?: string;
      repriceApi?: string;
      repriceVersion?: string;
      downshelfApi?: string;
      downshelfVersion?: string;
      editDetailApi?: string;
      editDetailVersion?: string;
      editApi?: string;
      editVersion?: string;
      deleteApi?: string;
      deleteVersion?: string;
    } = {},
  ) {
    this.polishApi = options.polishApi?.trim() || process.env.XIANYU_LISTING_POLISH_API?.trim() || 'mtop.taobao.idle.item.polish';
    this.polishVersion = options.polishVersion?.trim() || process.env.XIANYU_LISTING_POLISH_VERSION?.trim() || '2.0';
    this.repriceApi = options.repriceApi?.trim() || process.env.XIANYU_LISTING_REPRICE_API?.trim() || 'mtop.idle.pc.idleitem.updateprice';
    this.repriceVersion = options.repriceVersion?.trim() || process.env.XIANYU_LISTING_REPRICE_VERSION?.trim() || '1.0';
    this.downshelfApi = options.downshelfApi?.trim() || process.env.XIANYU_LISTING_DOWNSHELF_API?.trim() || 'mtop.taobao.idle.item.downshelf';
    this.downshelfVersion = options.downshelfVersion?.trim() || process.env.XIANYU_LISTING_DOWNSHELF_VERSION?.trim() || '2.0';
    this.editDetailApi = options.editDetailApi?.trim() || process.env.XIANYU_LISTING_EDIT_DETAIL_API?.trim() || 'mtop.idle.pc.idleitem.editDetail';
    this.editDetailVersion = options.editDetailVersion?.trim() || process.env.XIANYU_LISTING_EDIT_DETAIL_VERSION?.trim() || '1.0';
    this.editApi = options.editApi?.trim() || process.env.XIANYU_LISTING_EDIT_API?.trim() || 'mtop.idle.pc.idleitem.edit';
    this.editVersion = options.editVersion?.trim() || process.env.XIANYU_LISTING_EDIT_VERSION?.trim() || '1.0';
    this.deleteApi = options.deleteApi?.trim() || process.env.XIANYU_LISTING_DELETE_API?.trim() || 'mtop.alibaba.idle.seller.pc.item.delete';
    this.deleteVersion = options.deleteVersion?.trim() || process.env.XIANYU_LISTING_DELETE_VERSION?.trim() || '1.0';
  }

  async polishItem(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.polishApi,
      this.polishVersion,
      { itemId },
      { spm_cnt: 'a21ybx.item.0.0' },
      { referer: `https://www.goofish.com/item?id=${encodeURIComponent(itemId)}` },
    );
    return mapMtopOutcome(result, { treatAlreadyPolishedAsSuccess: true, defaultErrorCode: 'POLISH_FAILED', defaultMessage: '闲鱼商品擦亮失败' });
  }

  async updateItemPrice(input: { adminId: string; accountId: string; externalItemId: string; targetPriceMinor: number }): Promise<ListingOpExecutionResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const priceYuan = (Math.trunc(input.targetPriceMinor) / 100).toFixed(2);
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.repriceApi,
      this.repriceVersion,
      { itemId, price: priceYuan, priceInCent: String(Math.trunc(input.targetPriceMinor)) },
      { spm_cnt: 'a21ybx.personal.0.0' },
      { referer: `https://www.goofish.com/item?id=${encodeURIComponent(itemId)}` },
    );
    const mapped = mapMtopOutcome(result, { defaultErrorCode: 'REPRICE_FAILED', defaultMessage: '闲鱼商品调价失败' });
    if (mapped.unsupportedOnWeb) {
      const fallback = await this.editRemoteItem({
        adminId: input.adminId,
        accountId: input.accountId,
        externalItemId: itemId,
        patch: { priceMinor: input.targetPriceMinor },
      });
      if (fallback.success) return fallback;
    }
    return mapped;
  }

  async downshelfItem(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.downshelfApi,
      this.downshelfVersion,
      { itemId },
      { spm_cnt: 'a21ybx.item.0.0' },
      { referer: `https://www.goofish.com/item?id=${encodeURIComponent(itemId)}` },
    );
    return mapMtopOutcome(result, { defaultErrorCode: 'DOWNSHELF_FAILED', defaultMessage: '闲鱼商品下架失败' });
  }

  async fetchItemEditDetail(input: { adminId: string; accountId: string; externalItemId: string }): Promise<RemoteItemEditDetailResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.editDetailApi,
      this.editDetailVersion,
      { itemId },
      { spm_cnt: 'a21ybx.publish.0.0' },
      { referer: `https://www.goofish.com/publish?itemId=${encodeURIComponent(itemId)}` },
    );
    const mapped = mapMtopOutcome(result, { defaultErrorCode: 'EDIT_DETAIL_FAILED', defaultMessage: '获取闲鱼商品可编辑详情失败' });
    if (!mapped.success) return mapped;
    const rawData = asRecord(asRecord(result.response).data);
    return {
      ...mapped,
      summary: summarizeRemoteEditDetail(itemId, rawData),
      rawEditDetail: rawData,
    };
  }

  async editRemoteItem(input: { adminId: string; accountId: string; externalItemId: string; patch: RemoteItemEditPatch }): Promise<ListingOpExecutionResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const detail = await this.fetchItemEditDetail({
      adminId: input.adminId,
      accountId: input.accountId,
      externalItemId: itemId,
    });
    if (!detail.success || !detail.rawEditDetail) {
      return {
        success: false,
        riskTriggered: detail.riskTriggered,
        unsupportedOnWeb: detail.unsupportedOnWeb,
        errorCode: detail.errorCode ?? 'EDIT_DETAIL_FAILED',
        message: detail.message ?? '无法获取闲鱼商品可编辑详情',
        raw: detail.raw,
      };
    }
    const payload = buildRemoteEditPayload(detail.rawEditDetail, itemId, input.patch);
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.editApi,
      this.editVersion,
      payload,
      { spm_cnt: 'a21ybx.publish.0.0' },
      { referer: `https://www.goofish.com/publish?itemId=${encodeURIComponent(itemId)}` },
    );
    return mapMtopOutcome(result, { defaultErrorCode: 'REMOTE_EDIT_FAILED', defaultMessage: '闲鱼商品远端编辑失败' });
  }

  async reshelfItem(input: { adminId: string; accountId: string; externalItemId: string; patch?: RemoteItemEditPatch }): Promise<ListingOpExecutionResult> {
    return this.editRemoteItem({
      adminId: input.adminId,
      accountId: input.accountId,
      externalItemId: input.externalItemId,
      patch: input.patch ?? {},
    });
  }

  async deleteRemoteItem(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult> {
    const itemId = input.externalItemId.trim();
    if (!itemId) {
      return { success: false, riskTriggered: false, errorCode: 'EXTERNAL_ITEM_ID_MISSING', message: '商品未关联闲鱼外部商品 ID' };
    }
    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      this.deleteApi,
      this.deleteVersion,
      { itemId, draftId: null },
      { spm_cnt: 'a21107h.42829799.0.0' },
      { referer: 'https://www.goofish.com/personal' },
    );
    return mapMtopOutcome(result, { defaultErrorCode: 'REMOTE_DELETE_FAILED', defaultMessage: '闲鱼线上商品删除失败' });
  }
}
