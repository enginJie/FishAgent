import type { MarketSearchCandidate } from './market-domain.js';
import type { XianyuItemDetailSummary } from './xianyu-item-detail-mapper.js';
import { mapXianyuItemDetail } from './xianyu-item-detail-mapper.js';
import { mapXianyuMarketSearchPage } from './xianyu-market-mapper.js';
import type { XianyuMtopClient } from './xianyu-mtop.js';

export const XIANYU_MARKET_SEARCH_API = 'mtop.taobao.idlemtopsearch.pc.search';

export interface MarketSearchRequest {
  adminId: string;
  accountId: string;
  keyword: string;
  pageNumber?: number;
  rowsPerPage?: number;
  sortField?: 'create' | 'price';
  sortValue?: 'desc' | 'asc';
  minPriceYuan?: number;
  maxPriceYuan?: number;
}

export interface MarketSearchResponse {
  success: boolean;
  items: MarketSearchCandidate[];
  hasMore: boolean;
  errorCode?: string;
  message?: string;
  riskTriggered: boolean;
}

export interface MarketItemDetailResponse {
  success: boolean;
  soldOrRemoved: boolean;
  detail?: XianyuItemDetailSummary;
  errorCode?: string;
  message?: string;
  riskTriggered: boolean;
}

export interface MarketSearchPort {
  searchItems(input: MarketSearchRequest): Promise<MarketSearchResponse>;
  fetchItemDetail(input: { adminId: string; accountId: string; externalItemId: string }): Promise<MarketItemDetailResponse>;
}

const RISK_PATTERN = /RGV587|FAIL_SYS_USER_VALIDATE|VERIFICATION_REQUIRED|PUNISH|CAPTCHA|LIMIT/i;
const REMOVED_PATTERN = /ITEM_NOT_FOUND|OFF_SHELF|SOLD_OUT|DELETED|已下架|已卖出|不存在/i;

export function isRiskSignal(errorCode?: string, message?: string): boolean {
  return RISK_PATTERN.test(`${errorCode ?? ''} ${message ?? ''}`);
}

export class XianyuMarketSearchAdapter implements MarketSearchPort {
  constructor(private readonly mtop: XianyuMtopClient) {}

  async searchItems(input: MarketSearchRequest): Promise<MarketSearchResponse> {
    const pageNumber = Math.max(1, Math.min(5, Math.trunc(input.pageNumber ?? 1)));
    const rowsPerPage = Math.max(10, Math.min(30, Math.trunc(input.rowsPerPage ?? 30)));
    const sortField = input.sortField ?? 'create';
    const sortValue = input.sortValue ?? (sortField === 'price' ? 'asc' : 'desc');

    const payload: Record<string, unknown> = {
      pageNumber,
      keyword: input.keyword.trim(),
      fromFilter: true,
      rowsPerPage,
      sortValue,
      sortField,
      customDistance: '',
      gps: '',
      propValueStr: {
        searchFilter: buildSearchFilter(input.minPriceYuan, input.maxPriceYuan),
      },
      customGps: '',
      searchReqFromPage: 'pcSearch',
      extraFilterValue: '{}',
      userPositionJson: '{}',
    };

    const result = await this.mtop.callApi(
      input.adminId,
      input.accountId,
      XIANYU_MARKET_SEARCH_API,
      '1.0',
      payload,
      { spm_cnt: 'a21ybx.search.0.0' },
      { referer: `https://www.goofish.com/search?q=${encodeURIComponent(input.keyword.trim())}` },
    );

    if (!result.success) {
      return {
        success: false,
        items: [],
        hasMore: false,
        errorCode: result.errorCode,
        message: result.message,
        riskTriggered: isRiskSignal(result.errorCode, result.message),
      };
    }

    const mapped = mapXianyuMarketSearchPage(result.response);
    return {
      success: true,
      items: mapped.items,
      hasMore: mapped.hasMore,
      riskTriggered: false,
    };
  }

  async fetchItemDetail(input: { adminId: string; accountId: string; externalItemId: string }): Promise<MarketItemDetailResponse> {
    const result = await this.mtop.fetchItemDetail(input.adminId, input.accountId, input.externalItemId);
    if (!result.success) {
      const removed = REMOVED_PATTERN.test(`${result.errorCode ?? ''} ${result.message ?? ''}`);
      return {
        success: false,
        soldOrRemoved: removed,
        errorCode: result.errorCode,
        message: result.message,
        riskTriggered: !removed && isRiskSignal(result.errorCode, result.message),
      };
    }
    const detail = result.summary ?? mapXianyuItemDetail(result.response, input.externalItemId);
    const dataRecord = (result.response?.data ?? {}) as Record<string, unknown>;
    const itemDo = (dataRecord.itemDO ?? {}) as Record<string, unknown>;
    const itemStatus = String(itemDo.itemStatus ?? itemDo.status ?? '');
    const soldOrRemoved = itemStatus === '1' || itemStatus === '2' || itemDo.sold === true || detail.quantity === 0;
    return {
      success: true,
      soldOrRemoved,
      detail,
      riskTriggered: false,
    };
  }
}

function buildSearchFilter(minPriceYuan?: number, maxPriceYuan?: number): string {
  const parts: string[] = [];
  if (typeof minPriceYuan === 'number' && Number.isFinite(minPriceYuan) && minPriceYuan >= 0) {
    parts.push(`priceRange:${minPriceYuan},${typeof maxPriceYuan === 'number' && Number.isFinite(maxPriceYuan) ? maxPriceYuan : ''}`);
  } else if (typeof maxPriceYuan === 'number' && Number.isFinite(maxPriceYuan) && maxPriceYuan >= 0) {
    parts.push(`priceRange:,${maxPriceYuan}`);
  }
  return parts.join(';');
}
