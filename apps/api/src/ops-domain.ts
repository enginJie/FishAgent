export const BUYER_RISK_LEVELS = ['blacklist', 'greylist', 'vip'] as const;
export type BuyerRiskLevel = (typeof BUYER_RISK_LEVELS)[number];
export const BUYER_RISK_LEVEL_SET: ReadonlySet<string> = new Set(BUYER_RISK_LEVELS);

export const BUYER_RISK_SOURCES = ['manual', 'refund_history', 'chat_risk', 'mcp'] as const;
export type BuyerRiskSource = (typeof BUYER_RISK_SOURCES)[number];
export const BUYER_RISK_SOURCE_SET: ReadonlySet<string> = new Set(BUYER_RISK_SOURCES);

export const GOODS_KINDS = ['physical', 'virtual'] as const;
export type GoodsKind = (typeof GOODS_KINDS)[number];
export const GOODS_KIND_SET: ReadonlySet<string> = new Set(GOODS_KINDS);

export interface BuyerRiskEntryRecord {
  id: string;
  adminId: string;
  accountId?: string;
  buyerRef: string;
  buyerNickname?: string;
  riskLevel: BuyerRiskLevel;
  blockAutoDelivery: boolean;
  forceHandoff: boolean;
  reason: string;
  tags: string[];
  source: BuyerRiskSource;
  hitCount: number;
  lastHitAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductPricingPolicyRecord {
  productId: string;
  adminId: string;
  accountId: string;
  goodsKind: GoodsKind;
  firstOfferFloorMinor?: number;
  hardFloorMinor?: number;
  freeShippingFloorMinor?: number;
  agingRelaxEnabled: boolean;
  agingDaysThreshold: number;
  agingExtraDiscountMinor: number;
  linkedMarketRuleId?: string;
  negotiationNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface EffectiveProductPricingPolicy extends ProductPricingPolicyRecord {
  listPriceMinor?: number;
  productAgeDays: number;
  agingRelaxApplied: boolean;
  effectiveFirstOfferFloorMinor?: number;
  effectiveHardFloorMinor?: number;
  marketMedian7dMinor?: number;
  marketMedian30dMinor?: number;
}

export interface PriceFloorGuardResult {
  allowed: boolean;
  violatedAmountMinor?: number;
  hardFloorMinor?: number;
  matchedSnippet?: string;
}

export interface BuyerChatRiskSignal {
  code: 'buyer_cut_on_delivery' | 'buyer_threat_court' | 'buyer_off_platform' | 'buyer_rebate_scam';
  label: string;
}

/**
 * Normalize Xianyu user ID for exact buyer risk matching.
 * Strips `@goofish` domain suffix and whitespace; never performs substring matching.
 */
export function normalizeBuyerRiskRef(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let value = raw.trim();
  if (!value) return undefined;
  value = value.replace(/@goofish$/i, '').trim();
  if (!value || value.length > 120) return undefined;
  return value;
}

export function computeEffectivePricingPolicy(
  policy: ProductPricingPolicyRecord,
  options: {
    listPriceMinor?: number;
    productCreatedAt?: string;
    marketMedian7dMinor?: number;
    marketMedian30dMinor?: number;
    nowMs?: number;
  } = {},
): EffectiveProductPricingPolicy {
  const nowMs = options.nowMs ?? Date.now();
  const createdMs = options.productCreatedAt ? Date.parse(options.productCreatedAt) : Number.NaN;
  const productAgeDays = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 86_400_000)) : 0;
  const agingRelaxApplied = Boolean(
    policy.agingRelaxEnabled
    && policy.agingExtraDiscountMinor > 0
    && productAgeDays >= policy.agingDaysThreshold,
  );
  const extra = agingRelaxApplied ? policy.agingExtraDiscountMinor : 0;
  const effectiveHardFloorMinor = policy.hardFloorMinor !== undefined
    ? Math.max(0, policy.hardFloorMinor - extra)
    : undefined;
  const effectiveFirstOfferFloorMinor = policy.firstOfferFloorMinor !== undefined
    ? Math.max(effectiveHardFloorMinor ?? 0, policy.firstOfferFloorMinor - extra)
    : undefined;

  return {
    ...policy,
    listPriceMinor: options.listPriceMinor,
    productAgeDays,
    agingRelaxApplied,
    effectiveFirstOfferFloorMinor,
    effectiveHardFloorMinor,
    marketMedian7dMinor: options.marketMedian7dMinor,
    marketMedian30dMinor: options.marketMedian30dMinor,
  };
}

const BUYER_CHAT_RISK_PATTERNS: Array<{ code: BuyerChatRiskSignal['code']; label: string; pattern: RegExp }> = [
  { code: 'buyer_cut_on_delivery', label: '疑似到手刀话术', pattern: /到手刀|收到再议价|签收后再谈价/i },
  { code: 'buyer_threat_court', label: '提及小法庭/投诉施压', pattern: /小法庭|12315|工商投诉|消协投诉|举报封号/i },
  { code: 'buyer_off_platform', label: '引导站外交易/加微', pattern: /加我?微[信x]?|加\s*v\b|站外转账|支付宝直接转|微信直接转|咸鱼外交易/i },
  { code: 'buyer_rebate_scam', label: '异常返现/先确认诉求', pattern: /(先确认收货.{0,10}返现|返现.{0,10}确认收货|刷单返佣)/i },
];

export function detectBuyerChatRiskSignals(text: string | undefined): BuyerChatRiskSignal[] {
  if (!text?.trim()) return [];
  const hits: BuyerChatRiskSignal[] = [];
  for (const item of BUYER_CHAT_RISK_PATTERNS) {
    if (item.pattern.test(text)) hits.push({ code: item.code, label: item.label });
  }
  return hits;
}

const COMMIT_BEFORE_AMOUNT_RE = /(?:可以|行|成|好|成交|最低|底价|给你|算你|改价(?:到|为|成)?|拍下?|一口价|降到|优惠到|卖你|出你|到手(?:价)?)\s*[¥￥]?\s*(\d{1,7}(?:\.\d{1,2})?)\s*(元|块|r|rmb)?/gi;
const AMOUNT_BEFORE_COMMIT_RE = /[¥￥]?\s*(\d{1,7}(?:\.\d{1,2})?)\s*(元|块|r|rmb)?\s*(?:可以|行|成|好|拍|直接拍|给你|拿走|带走|卖给你|出给你|成交|包邮)/gi;
const NEGATION_RE = /(?:不行|不能|不可|不卖|不出|做不到|不了|太低|亏本|达不到|高于|低于|少于|超过|至少要|不接受|没法|无法|不议价)/;
const DELTA_OR_FEE_PREFIX_RE = /(?:优惠|减|立减|便宜|让利|少|降|折扣|差价|运费|邮费|快递费?|顺丰|包装费?|定金|押金|押|补差)\s*[¥￥]?$/;
const NON_PRICE_UNIT_PREFIX_RE = /^(?:g|gb|tb|mb|m|核|代|年|月|天|小时|分钟|秒|成新|新|寸|w|hz|mm|cm|kg|克|件|台|个|张|次|%|折)/i;

/**
 * Deterministic pre-send numeric guard that blocks AI replies promising a selling
 * price strictly below the product's effective hard floor.
 */
export function evaluateReplyPriceFloorGuard(
  replyText: string,
  pricing: Pick<EffectiveProductPricingPolicy, 'effectiveHardFloorMinor' | 'hardFloorMinor'> | undefined,
): PriceFloorGuardResult {
  const floorMinor = pricing?.effectiveHardFloorMinor ?? pricing?.hardFloorMinor;
  if (floorMinor === undefined || !Number.isFinite(floorMinor) || floorMinor <= 0) {
    return { allowed: true };
  }
  const normalized = replyText.trim();
  if (!normalized) return { allowed: true };

  // Split into sentence/clause segments so negations apply locally to their own clause.
  const clauses = normalized.split(/[。！？!?\n；;，,]+/).map((c) => c.trim()).filter(Boolean);

  for (const clause of clauses) {
    if (NEGATION_RE.test(clause)) continue;

    for (const regex of [COMMIT_BEFORE_AMOUNT_RE, AMOUNT_BEFORE_COMMIT_RE]) {
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(clause)) !== null) {
        const rawNumber = match[1];
        const unit = match[2];
        const amountYuan = Number(rawNumber);
        if (!Number.isFinite(amountYuan) || amountYuan <= 0) continue;

        const matchStart = match.index;
        const numberIndex = match[0].indexOf(rawNumber);
        const beforeNumber = clause.slice(0, matchStart + Math.max(0, numberIndex)).trim();
        const afterNumber = clause.slice(matchStart + Math.max(0, numberIndex) + rawNumber.length).trim();

        // Skip discount deltas ("优惠100元") and shipping/deposit fees ("运费25元")
        if (DELTA_OR_FEE_PREFIX_RE.test(beforeNumber)) continue;
        // Skip non-currency spec numbers ("16G", "256GB", "98新") unless currency unit present
        if (!unit && NON_PRICE_UNIT_PREFIX_RE.test(afterNumber)) continue;
        // Ignore single-digit bare numbers without currency symbol/unit (e.g. "1可以", "2件包邮")
        if (!unit && !/[¥￥]/.test(match[0]) && amountYuan < 10) continue;

        const amountMinor = Math.round(amountYuan * 100);
        if (amountMinor < floorMinor) {
          return {
            allowed: false,
            violatedAmountMinor: amountMinor,
            hardFloorMinor: floorMinor,
            matchedSnippet: match[0].trim(),
          };
        }
      }
    }
  }

  return { allowed: true, hardFloorMinor: floorMinor };
}
