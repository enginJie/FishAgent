import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../shared/ui/ToastProvider';
import { AccountContextProvider } from '../../app/account-context';
import { createOpsApi, type OpsApi } from './api';
import { OpsPage } from './components/OpsPage';
import type { ProductsApi } from '../products/api';

function createMockAccountsApi() {
  return {
    list: vi.fn().mockResolvedValue({
      items: [{ id: 'acc-1', displayName: '主号', sellerRef: '1001', status: 'connected', platform: 'xianyu', createdAt: '', updatedAt: '' }],
      total: 1,
      page: 1,
      pageSize: 50,
      totalPages: 1,
    }),
  } as unknown as Parameters<typeof AccountContextProvider>[0]['api'];
}

describe('Ops feature (VS-5 Buyer Risk & Product Pricing Policy)', () => {
  it('renders OpsPage with buyer risk and pricing policy tabs', () => {
    const opsApi: OpsApi = {
      listBuyerRisk: vi.fn().mockResolvedValue({ items: [] }),
      upsertBuyerRisk: vi.fn(),
      updateBuyerRisk: vi.fn(),
      deleteBuyerRisk: vi.fn(),
      getProductPricingPolicy: vi.fn(),
      saveProductPricingPolicy: vi.fn(),
      listDigestSchedules: vi.fn().mockResolvedValue({ items: [] }),
      createDigestSchedule: vi.fn(),
      updateDigestSchedule: vi.fn(),
      deleteDigestSchedule: vi.fn(),
      previewDigest: vi.fn(),
      sendDigestNow: vi.fn(),
      listDigestRuns: vi.fn().mockResolvedValue({ items: [] }),
      listStockAlerts: vi.fn().mockResolvedValue({ items: [] }),
      checkStockAlerts: vi.fn(),
      saveCouponStockAlertRule: vi.fn(),
      getLedgerSettings: vi.fn().mockResolvedValue({ settings: { adminId: 'adm-1', platformFeeBps: 60, defaultPhysicalShippingMinor: 1200, updatedAt: '' } }),
      updateLedgerSettings: vi.fn(),
      getProfitSummary: vi.fn().mockResolvedValue({
        summary: {
          totals: { orderCount: 0, grossRevenueMinor: 0, refundMinor: 0, effectiveRevenueMinor: 0, itemCostMinor: 0, shippingCostMinor: 0, extraCostMinor: 0, platformFeeMinor: 0, totalCostMinor: 0, netProfitMinor: 0, missingCostOrderCount: 0 },
          byGoodsKind: {
            physical: { orderCount: 0, grossRevenueMinor: 0, refundMinor: 0, effectiveRevenueMinor: 0, itemCostMinor: 0, shippingCostMinor: 0, extraCostMinor: 0, platformFeeMinor: 0, totalCostMinor: 0, netProfitMinor: 0, missingCostOrderCount: 0 },
            virtual: { orderCount: 0, grossRevenueMinor: 0, refundMinor: 0, effectiveRevenueMinor: 0, itemCostMinor: 0, shippingCostMinor: 0, extraCostMinor: 0, platformFeeMinor: 0, totalCostMinor: 0, netProfitMinor: 0, missingCostOrderCount: 0 },
          },
          byAccount: [],
        },
      }),
      listOrderLedger: vi.fn().mockResolvedValue({ items: [] }),
      patchOrderLedger: vi.fn(),
      getInventoryAging: vi.fn().mockResolvedValue({
        aging: {
          physical: { skuCount: 0, totalUnits: 0, totalCapitalMinor: 0, averageAgeDays: 0, buckets: { d0_7: 0, d8_14: 0, d15_30: 0, d30_plus: 0 }, items: [] },
          virtual: { batchCount: 0, totalAvailableCards: 0, totalCapitalMinor: 0, items: [] },
        },
      }),
      saveProductCostProfile: vi.fn(),
      saveCouponBatchCost: vi.fn(),
      getGrowthPolicy: vi.fn(),
      saveGrowthPolicy: vi.fn(),
      getGrowthDiagnostics: vi.fn(),
      scanGrowthDiagnostics: vi.fn(),
      listGrowthJobs: vi.fn(),
      approveGrowthJob: vi.fn(),
      rejectGrowthJob: vi.fn(),
      polishProductNow: vi.fn(),
    };
    const productsApi = {
      list: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 100, totalPages: 1 }),
    } as unknown as ProductsApi;

    const html = renderToStaticMarkup(
      <ToastProvider>
        <AccountContextProvider api={createMockAccountsApi()}>
          <OpsPage opsApi={opsApi} productsApi={productsApi} />
        </AccountContextProvider>
      </ToastProvider>,
    );

    expect(html).toContain('经营中心');
    expect(html).toContain('利润账本与库龄');
    expect(html).toContain('买家风控名单');
    expect(html).toContain('商品类型与议价底线');
    expect(html).toContain('经营日报与库存告警');
    expect(html).toContain('流量运营（擦亮与调价）');
    expect(html).toContain('真实利润总览');
  });

  it('calls exact REST endpoints in createOpsApi adapter', async () => {
    const transport = {
      get: vi.fn().mockResolvedValue({ success: true, data: { items: [] } }),
      post: vi.fn().mockResolvedValue({ success: true, data: { entry: { id: 'e1' } } }),
      put: vi.fn().mockResolvedValue({ success: true, data: { policy: { productId: 'p1', goodsKind: 'virtual' } } }),
      patch: vi.fn().mockResolvedValue({ success: true, data: { entry: { id: 'e1' } } }),
      delete: vi.fn().mockResolvedValue({ success: true, data: { deleted: true, id: 'e1' } }),
    };
    const api = createOpsApi(transport);
    await api.listBuyerRisk({ riskLevel: 'blacklist', q: '777' });
    expect(transport.get).toHaveBeenCalledWith('/api/v1/ops/buyer-risk?riskLevel=blacklist&q=777');

    await api.upsertBuyerRisk({ buyerRef: '777', riskLevel: 'blacklist', reason: '恶意退款' });
    expect(transport.post).toHaveBeenCalledWith('/api/v1/ops/buyer-risk', { buyerRef: '777', riskLevel: 'blacklist', reason: '恶意退款' });

    await api.saveProductPricingPolicy('p1', { goodsKind: 'virtual', hardFloorMinor: 9000 });
    expect(transport.put).toHaveBeenCalledWith('/api/v1/products/p1/pricing-policy', { goodsKind: 'virtual', hardFloorMinor: 9000 });
  });
});
