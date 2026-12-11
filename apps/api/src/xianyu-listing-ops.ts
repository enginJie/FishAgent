import { isRiskSignal } from './xianyu-market-search.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';

export interface ListingOpExecutionResult {
  success: boolean;
  riskTriggered: boolean;
  unsupportedOnWeb?: boolean;
  errorCode?: string;
  message?: string;
}

export interface XianyuListingOpsPort {
  polishItem(input: { adminId: string; accountId: string; externalItemId: string }): Promise<ListingOpExecutionResult>;
  updateItemPrice(input: { adminId: string; accountId: string; externalItemId: string; targetPriceMinor: number }): Promise<ListingOpExecutionResult>;
}

const UNSUPPORTED_API_RE = /API_NOT_FOUND|FAIL_SYS_API_NOT_FOUNDED|FAIL_BIZ_UNSUPPORTED|NOT_SUPPORT/i;

export class XianyuListingOpsAdapter implements XianyuListingOpsPort {
  private readonly polishApi: string;
  private readonly repriceApi: string;

  constructor(
    private readonly mtop: XianyuMtopClient,
    options: { polishApi?: string; repriceApi?: string } = {},
  ) {
    this.polishApi = options.polishApi?.trim() || process.env.XIANYU_LISTING_POLISH_API?.trim() || 'mtop.taobao.idle.pc.item.polish';
    this.repriceApi = options.repriceApi?.trim() || process.env.XIANYU_LISTING_REPRICE_API?.trim() || 'mtop.idle.pc.idleitem.updateprice';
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
      '1.0',
      { itemId },
      { spm_cnt: 'a21ybx.personal.0.0' },
      { referer: `https://www.goofish.com/item?id=${encodeURIComponent(itemId)}` },
    );
    return mapMtopOutcome(result);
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
      '1.0',
      { itemId, price: priceYuan, priceInCent: String(Math.trunc(input.targetPriceMinor)) },
      { spm_cnt: 'a21ybx.personal.0.0' },
      { referer: `https://www.goofish.com/item?id=${encodeURIComponent(itemId)}` },
    );
    return mapMtopOutcome(result);
  }
}

function mapMtopOutcome(result: { success: boolean; errorCode?: string; message?: string }): ListingOpExecutionResult {
  if (result.success) return { success: true, riskTriggered: false };
  const combined = `${result.errorCode ?? ''} ${result.message ?? ''}`;
  if (UNSUPPORTED_API_RE.test(combined)) {
    return {
      success: false,
      riskTriggered: false,
      unsupportedOnWeb: true,
      errorCode: 'LISTING_OP_UNSUPPORTED_ON_WEB',
      message: '当前闲鱼 Web MTOP 未开放该接口，已保留诊断建议与直达编辑链接供人工一键处理',
    };
  }
  return {
    success: false,
    riskTriggered: isRiskSignal(result.errorCode, result.message),
    errorCode: result.errorCode ?? 'XIANYU_LISTING_OP_FAILED',
    message: result.message ?? '闲鱼商品操作失败',
  };
}
