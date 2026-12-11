import type { GoodsKind } from './ops-domain.js';

export type LedgerCostConfidence = 'exact' | 'estimated' | 'missing';

export interface LedgerSettingsRecord {
  adminId: string;
  platformFeeBps: number; // default 60 = 0.6%
  defaultPhysicalShippingMinor: number; // default 1200 = ¥12.00
  updatedAt: string;
}

export interface ProductCostProfileRecord {
  productId: string;
  adminId: string;
  accountId: string;
  purchaseCostMinor?: number;
  refurbishCostMinor: number;
  defaultShippingCostMinor?: number;
  quantityOnHand: number;
  acquiredAt?: string;
  sourceMarketDealId?: string;
  sourceNote?: string;
  updatedAt: string;
}

export interface CouponBatchCostRecord {
  batchId: string;
  adminId: string;
  accountId: string;
  unitCostMinor: number;
  supplierNote?: string;
  updatedAt: string;
}

export interface OrderLedgerEntryRecord {
  orderId: string;
  adminId: string;
  accountId: string;
  orderNo: string;
  goodsKind: GoodsKind;
  grossRevenueMinor: number;
  refundMinor: number;
  itemCostMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  platformFeeMinor: number;
  netProfitMinor: number;
  costConfidence: LedgerCostConfidence;
  manualOverride: boolean;
  note?: string;
  orderCreatedAt: string;
  updatedAt: string;
}

export interface ProfitBreakdownTotals {
  orderCount: number;
  grossRevenueMinor: number;
  refundMinor: number;
  effectiveRevenueMinor: number;
  itemCostMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  platformFeeMinor: number;
  totalCostMinor: number;
  netProfitMinor: number;
  missingCostOrderCount: number;
  marginPct?: number;
  roiPct?: number;
}

export interface ProfitSummaryReport {
  from?: string;
  to?: string;
  totals: ProfitBreakdownTotals;
  byGoodsKind: {
    physical: ProfitBreakdownTotals;
    virtual: ProfitBreakdownTotals;
  };
  byAccount: Array<ProfitBreakdownTotals & { accountId: string; accountName: string }>;
}

export interface InventoryAgingReport {
  physical: {
    skuCount: number;
    totalUnits: number;
    totalCapitalMinor: number;
    averageAgeDays: number;
    buckets: { d0_7: number; d8_14: number; d15_30: number; d30_plus: number };
    items: Array<{
      productId: string;
      accountId: string;
      accountName: string;
      title: string;
      listPriceMinor?: number;
      unitCostMinor?: number;
      quantityOnHand: number;
      capitalMinor: number;
      ageDays: number;
      sourceNote?: string;
    }>;
  };
  virtual: {
    batchCount: number;
    totalAvailableCards: number;
    totalCapitalMinor: number;
    items: Array<{
      batchId: string;
      accountId: string;
      accountName: string;
      label: string;
      availableCount: number;
      unitCostMinor: number;
      capitalMinor: number;
      supplierNote?: string;
    }>;
  };
}

export function calculateOrderProfit(input: {
  grossRevenueMinor: number;
  refundMinor: number;
  itemCostMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  platformFeeBps: number;
  explicitPlatformFeeMinor?: number;
}): {
  effectiveRevenueMinor: number;
  platformFeeMinor: number;
  totalCostMinor: number;
  netProfitMinor: number;
} {
  const gross = Math.max(0, Math.trunc(input.grossRevenueMinor));
  const refund = Math.max(0, Math.min(gross, Math.trunc(input.refundMinor)));
  const effectiveRevenueMinor = Math.max(0, gross - refund);
  const platformFeeMinor = input.explicitPlatformFeeMinor !== undefined
    ? Math.max(0, Math.trunc(input.explicitPlatformFeeMinor))
    : Math.round((effectiveRevenueMinor * Math.max(0, input.platformFeeBps)) / 10_000);
  const itemCost = Math.max(0, Math.trunc(input.itemCostMinor));
  const shipping = Math.max(0, Math.trunc(input.shippingCostMinor));
  const extra = Math.max(0, Math.trunc(input.extraCostMinor));
  const totalCostMinor = itemCost + shipping + extra + platformFeeMinor;
  const netProfitMinor = effectiveRevenueMinor - totalCostMinor;
  return { effectiveRevenueMinor, platformFeeMinor, totalCostMinor, netProfitMinor };
}

export function aggregateProfitTotals(entries: OrderLedgerEntryRecord[]): ProfitBreakdownTotals {
  let grossRevenueMinor = 0;
  let refundMinor = 0;
  let itemCostMinor = 0;
  let shippingCostMinor = 0;
  let extraCostMinor = 0;
  let platformFeeMinor = 0;
  let netProfitMinor = 0;
  let missingCostOrderCount = 0;

  for (const e of entries) {
    grossRevenueMinor += e.grossRevenueMinor;
    refundMinor += e.refundMinor;
    itemCostMinor += e.itemCostMinor;
    shippingCostMinor += e.shippingCostMinor;
    extraCostMinor += e.extraCostMinor;
    platformFeeMinor += e.platformFeeMinor;
    netProfitMinor += e.netProfitMinor;
    if (e.costConfidence === 'missing') missingCostOrderCount += 1;
  }

  const effectiveRevenueMinor = Math.max(0, grossRevenueMinor - refundMinor);
  const totalCostMinor = itemCostMinor + shippingCostMinor + extraCostMinor + platformFeeMinor;
  const marginPct = effectiveRevenueMinor > 0
    ? Number(((netProfitMinor / effectiveRevenueMinor) * 100).toFixed(2))
    : undefined;
  const roiPct = totalCostMinor > 0
    ? Number(((netProfitMinor / totalCostMinor) * 100).toFixed(2))
    : undefined;

  return {
    orderCount: entries.length,
    grossRevenueMinor,
    refundMinor,
    effectiveRevenueMinor,
    itemCostMinor,
    shippingCostMinor,
    extraCostMinor,
    platformFeeMinor,
    totalCostMinor,
    netProfitMinor,
    missingCostOrderCount,
    marginPct,
    roiPct,
  };
}

function csvCell(raw: string | number | undefined): string {
  let value = raw === undefined ? '' : String(raw);
  // Neutralize spreadsheet formula injection characters
  if (/^[=+\-@\t\r]/.test(value)) value = `'${value}`;
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

function minorToYuan(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function renderOrderLedgerCsv(entries: OrderLedgerEntryRecord[], accountNames: Map<string, string>): string {
  const header = [
    '订单号',
    '下单时间',
    '所属账号',
    '商品类型',
    '实收金额(元)',
    '退款(元)',
    '采购/卡密成本(元)',
    '运费(元)',
    '其他成本(元)',
    '平台服务费(元)',
    '真实净利润(元)',
    '成本可信度',
    '人工覆盖',
    '备注',
  ];
  const rows = entries.map((e) => [
    e.orderNo,
    e.orderCreatedAt,
    accountNames.get(e.accountId) ?? e.accountId,
    e.goodsKind === 'virtual' ? '虚拟/卡密' : '实物/二手',
    minorToYuan(e.grossRevenueMinor),
    minorToYuan(e.refundMinor),
    minorToYuan(e.itemCostMinor),
    minorToYuan(e.shippingCostMinor),
    minorToYuan(e.extraCostMinor),
    minorToYuan(e.platformFeeMinor),
    minorToYuan(e.netProfitMinor),
    e.costConfidence,
    e.manualOverride ? '是' : '否',
    e.note ?? '',
  ]);
  const lines = [header, ...rows].map((cols) => cols.map(csvCell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
