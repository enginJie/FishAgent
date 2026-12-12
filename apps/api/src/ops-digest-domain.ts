export const DIGEST_CADENCES = ['daily', 'weekly'] as const;
export type DigestCadence = (typeof DIGEST_CADENCES)[number];

export interface DigestScheduleRecord {
  id: string;
  adminId: string;
  name: string;
  enabled: boolean;
  cadence: DigestCadence;
  sendHour: number;
  sendMinute: number;
  weekday?: number; // 0 = Sunday .. 6 = Saturday
  timezone: string;
  accountIds?: string[];
  staleDaysThreshold: number;
  lowStockThreshold: number;
  lastSentAt?: string;
  nextRunAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CouponStockAlertRuleRecord {
  batchId: string;
  adminId: string;
  accountId: string;
  enabled: boolean;
  lowStockThreshold: number;
  lowDaysThreshold: number;
  cooldownHours: number;
  lastAlertedAt?: string;
  updatedAt: string;
}

export interface CouponStockStatusItem {
  batchId: string;
  accountId: string;
  accountName: string;
  label: string;
  status: string;
  availableCount: number;
  totalCount: number;
  consumedLast7d: number;
  dailyBurnRate: number;
  estimatedDaysLeft?: number;
  lowStockThreshold: number;
  lowDaysThreshold: number;
  alertEnabled: boolean;
  isLowStock: boolean;
  alertReason?: string;
  lastAlertedAt?: string;
}

export interface StalePhysicalProductItem {
  productId: string;
  accountId: string;
  accountName: string;
  title: string;
  priceMinor?: number;
  ageDays: number;
}

export interface OpsBusinessProfitDigestSnippet {
  netProfitMinor: number;
  grossRevenueMinor: number;
  totalCostMinor: number;
  platformFeeMinor: number;
  shippingCostMinor: number;
  refundMinor: number;
  missingCostOrderCount: number;
  marginPct?: number;
}

export interface OpsBusinessSummary {
  windowStart: string;
  windowEnd: string;
  windowHours: number;
  accountCount: number;
  orders: {
    totalCount: number;
    paidCount: number;
    refundCount: number;
    paidRevenueMinor: number;
    physicalCount: number;
    physicalRevenueMinor: number;
    virtualCount: number;
    virtualRevenueMinor: number;
  };
  customerService: {
    pendingHandoffConversations: number;
    buyerRiskEntryCount: number;
    buyerRiskTotalHits: number;
  };
  lowStockBatches: CouponStockStatusItem[];
  stalePhysicalProducts: StalePhysicalProductItem[];
  market: {
    activeRules: number;
    dealsInWindow: number;
    topDeals: Array<{
      dealId: string;
      title: string;
      priceMinor: number;
      discountPct?: number;
      aiScore?: number;
    }>;
  };
  profit?: OpsBusinessProfitDigestSnippet;
}

export interface DigestRunRecord {
  id: string;
  adminId: string;
  scheduleId?: string;
  windowStart: string;
  windowEnd: string;
  summary: OpsBusinessSummary;
  markdownBody: string;
  deliveryCount: number;
  createdAt: string;
}

function zonedClockParts(ms: number, timezone: string): { year: number; month: number; day: number; hour: number; minute: number; weekday: number } {
  const tz = timezone || 'Asia/Shanghai';
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    weekday: weekdayMap[map.weekday ?? 'Sun'] ?? 0,
  };
}

/**
 * Compute next UTC ISO timestamp for a daily/weekly digest schedule in the given IANA timezone.
 */
export function computeNextDigestRunAt(
  schedule: Pick<DigestScheduleRecord, 'cadence' | 'sendHour' | 'sendMinute' | 'weekday' | 'timezone'>,
  nowMs = Date.now(),
): string {
  const tz = schedule.timezone || 'Asia/Shanghai';
  // Start searching from the next whole minute to ensure strictly future execution.
  const startMinuteMs = Math.ceil((nowMs + 1_000) / 60_000) * 60_000;
  const targetWeekday = schedule.cadence === 'weekly' ? (schedule.weekday ?? 1) : undefined;

  // Coarse step by 1 hour up to 8 days to find matching day/hour, then refine minute-by-minute.
  // Accurate even across DST transitions and arbitrary IANA zones.
  const maxDays = 8;
  let probeMs = startMinuteMs;
  const endMs = startMinuteMs + maxDays * 86_400_000;

  // First align to target minute offset by checking current minute
  const startParts = zonedClockParts(probeMs, tz);
  const deltaMin = (schedule.sendMinute - startParts.minute + 60) % 60;
  probeMs += deltaMin * 60_000;

  while (probeMs <= endMs) {
    const p = zonedClockParts(probeMs, tz);
    if (p.minute === schedule.sendMinute && p.hour === schedule.sendHour) {
      if (targetWeekday === undefined || p.weekday === targetWeekday) {
        return new Date(probeMs).toISOString();
      }
    }
    probeMs += 60 * 60_000;
  }
  return new Date(startMinuteMs + 86_400_000).toISOString();
}

function fmtYuan(minor: number): string {
  return `¥${(minor / 100).toFixed(2)}`;
}

export function renderDigestMarkdown(summary: OpsBusinessSummary, title = 'FishAgent 经营简报'): string {
  const lines: string[] = [
    `### ${title}`,
    `统计窗口：${summary.windowStart.slice(0, 16).replace('T', ' ')} ～ ${summary.windowEnd.slice(0, 16).replace('T', ' ')}（共 ${summary.accountCount} 个账号）`,
    '',
    '**1. 成交概览（实物 + 虚拟分拆）**',
    `- 已支付订单：${summary.orders.paidCount} 单 / 成交额 ${fmtYuan(summary.orders.paidRevenueMinor)}（总订单 ${summary.orders.totalCount}，退款/售后 ${summary.orders.refundCount}）`,
    `- 实物/二手：${summary.orders.physicalCount} 单（${fmtYuan(summary.orders.physicalRevenueMinor)}）｜虚拟/卡密：${summary.orders.virtualCount} 单（${fmtYuan(summary.orders.virtualRevenueMinor)}）`,
  ];

  if (summary.profit) {
    const marginText = summary.profit.marginPct !== undefined ? `（净利率 ${summary.profit.marginPct.toFixed(1)}%）` : '';
    lines.push(
      '',
      '**2. 利润账本摘要**',
      `- 真实净利：${fmtYuan(summary.profit.netProfitMinor)}${marginText}｜成本 ${fmtYuan(summary.profit.totalCostMinor)}｜手续费 ${fmtYuan(summary.profit.platformFeeMinor)}｜运费 ${fmtYuan(summary.profit.shippingCostMinor)}`,
      ...(summary.profit.missingCostOrderCount > 0 ? [`- 提示：有 ${summary.profit.missingCostOrderCount} 笔订单尚未补录采购成本`] : []),
    );
  }

  lines.push(
    '',
    '**3. 客服与买家风控**',
    `- 待人工接管会话：${summary.customerService.pendingHandoffConversations} 条｜风控名单：${summary.customerService.buyerRiskEntryCount} 人（累计拦截 ${summary.customerService.buyerRiskTotalHits} 次）`,
  );

  lines.push('', '**4. 虚拟卡密库存水位**');
  if (summary.lowStockBatches.length === 0) {
    lines.push('- 全部卡密批次库存充足，暂无低库存预警。');
  } else {
    for (const batch of summary.lowStockBatches.slice(0, 8)) {
      const days = batch.estimatedDaysLeft !== undefined ? `，预计可售 ${batch.estimatedDaysLeft.toFixed(1)} 天` : '';
      lines.push(`- ⚠️ ${batch.label}（${batch.accountName}）：剩余 **${batch.availableCount}** 张（近7日消耗 ${batch.consumedLast7d}${days}）`);
    }
  }

  lines.push('', '**5. 实物滞销提醒**');
  if (summary.stalePhysicalProducts.length === 0) {
    lines.push('- 暂无超过库龄阈值的滞销实物商品。');
  } else {
    for (const item of summary.stalePhysicalProducts.slice(0, 5)) {
      lines.push(`- ⏳ ${item.title.slice(0, 32)}（${item.accountName}）：已上架 ${item.ageDays} 天，当前 ${item.priceMinor !== undefined ? fmtYuan(item.priceMinor) : '—'}`);
    }
  }

  lines.push('', '**6. 低频选品盯盘**');
  lines.push(`- 启用规则：${summary.market.activeRules} 条｜本周期捡漏/降价命中：${summary.market.dealsInWindow} 条`);
  for (const deal of summary.market.topDeals.slice(0, 3)) {
    const disc = deal.discountPct !== undefined ? ` (-${deal.discountPct.toFixed(0)}%)` : '';
    const score = deal.aiScore !== undefined ? ` · AI ${deal.aiScore}分` : '';
    lines.push(`- 🔥 ${fmtYuan(deal.priceMinor)}${disc}${score} · ${deal.title.slice(0, 30)}`);
  }

  return lines.join('\n');
}
