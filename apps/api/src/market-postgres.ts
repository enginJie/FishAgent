import type { Pool } from 'pg';
import type {
  AccountMarketPolicy,
  MarketActionMode,
  MarketAiEvalStatus,
  MarketDealActionStatus,
  MarketDealEventKind,
  MarketDealEventRecord,
  MarketInquireLogRecord,
  MarketInquireTriggerSource,
  MarketItemRecord,
  MarketItemStatus,
  MarketPriceBenchmarkRecord,
  MarketPriceSnapshotRecord,
  MarketSnapshotChangeKind,
  MarketWatchRuleRecord,
  MarketWatchRuleType,
} from './market-domain.js';
import type {
  CreateMarketDealEventRow,
  CreateMarketInquireLogRow,
  CreateMarketWatchRuleRow,
  MarketRepository,
  UpdateAccountMarketPolicyPatch,
  UpdateMarketWatchRuleRow,
  UpsertMarketItemRow,
} from './market-repository.js';

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function optIso(value: unknown): string | undefined {
  return value ? iso(value) : undefined;
}

function optNum(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function optStr(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function mapRuleRow(row: Record<string, unknown>): MarketWatchRuleRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    monitorAccountId: optStr(row.monitor_account_id),
    name: String(row.name),
    ruleType: String(row.rule_type) as MarketWatchRuleType,
    enabled: Boolean(row.enabled),
    queryKeyword: optStr(row.query_keyword),
    excludeKeywords: Array.isArray(row.exclude_keywords) ? row.exclude_keywords.map(String) : [],
    targetItemId: optStr(row.target_item_id),
    minPriceMinor: optNum(row.min_price_minor),
    maxPriceMinor: optNum(row.max_price_minor),
    discountThresholdPct: optNum(row.discount_threshold_pct),
    cityFilter: optStr(row.city_filter),
    freeShippingOnly: Boolean(row.free_shipping_only),
    personalSellerOnly: Boolean(row.personal_seller_only),
    pollIntervalSeconds: Number(row.poll_interval_seconds),
    nightSlowdownEnabled: Boolean(row.night_slowdown_enabled),
    aiFilterEnabled: Boolean(row.ai_filter_enabled),
    aiMinScore: Number(row.ai_min_score),
    aiCustomCriteria: optStr(row.ai_custom_criteria),
    actionMode: String(row.action_mode) as MarketActionMode,
    inquireTemplate: optStr(row.inquire_template),
    inquireMaxPerDay: Number(row.inquire_max_per_day),
    nextRunAt: iso(row.next_run_at),
    lastRunAt: optIso(row.last_run_at),
    lastStatus: optStr(row.last_status),
    lastError: optStr(row.last_error),
    consecutiveFailures: Number(row.consecutive_failures ?? 0),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapItemRow(row: Record<string, unknown>): MarketItemRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    externalItemId: String(row.external_item_id),
    title: String(row.title),
    description: optStr(row.description),
    categoryId: optStr(row.category_id),
    imageUrls: Array.isArray(row.image_urls) ? row.image_urls.map(String) : [],
    itemUrl: String(row.item_url),
    currentPriceMinor: Number(row.current_price_minor),
    initialPriceMinor: Number(row.initial_price_minor),
    lowestPriceMinor: Number(row.lowest_price_minor),
    highestPriceMinor: Number(row.highest_price_minor),
    priceChangeCount: Number(row.price_change_count ?? 0),
    status: String(row.status) as MarketItemStatus,
    wantCount: optNum(row.want_count),
    browseCount: optNum(row.browse_count),
    sellerRef: optStr(row.seller_ref),
    sellerNickname: optStr(row.seller_nickname),
    sellerCity: optStr(row.seller_city),
    sellerCreditLabel: optStr(row.seller_credit_label),
    sellerSoldCount: optNum(row.seller_sold_count),
    sellerItemCount: optNum(row.seller_item_count),
    sellerGoodRemarkCount: optNum(row.seller_good_remark_count),
    sellerBadRemarkCount: optNum(row.seller_bad_remark_count),
    xianyuPublishedAt: optIso(row.xianyu_published_at),
    firstSeenAt: iso(row.first_seen_at),
    lastSeenAt: iso(row.last_seen_at),
    lastDetailFetchedAt: optIso(row.last_detail_fetched_at),
  };
}

function mapSnapshotRow(row: Record<string, unknown>): MarketPriceSnapshotRecord {
  return {
    id: String(row.id),
    marketItemId: String(row.market_item_id),
    ruleId: optStr(row.rule_id),
    priceMinor: Number(row.price_minor),
    previousPriceMinor: optNum(row.previous_price_minor),
    status: String(row.status) as MarketItemStatus,
    wantCount: optNum(row.want_count),
    browseCount: optNum(row.browse_count),
    changeKind: String(row.change_kind) as MarketSnapshotChangeKind,
    observedAt: iso(row.observed_at),
  };
}

function mapBenchmarkRow(row: Record<string, unknown>): MarketPriceBenchmarkRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    ruleId: String(row.rule_id),
    windowDays: Number(row.window_days) as 7 | 30,
    sampleCount: Number(row.sample_count),
    activeMedianMinor: optNum(row.active_median_minor),
    activeP25Minor: optNum(row.active_p25_minor),
    activeP10Minor: optNum(row.active_p10_minor),
    soldMedianMinor: optNum(row.sold_median_minor),
    minObservedMinor: optNum(row.min_observed_minor),
    maxObservedMinor: optNum(row.max_observed_minor),
    computedAt: iso(row.computed_at),
  };
}

function mapDealRow(row: Record<string, unknown>, item?: MarketItemRecord): MarketDealEventRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    ruleId: String(row.rule_id),
    ruleName: optStr(row.rule_name),
    marketItemId: String(row.market_item_id),
    item,
    eventKind: String(row.event_kind) as MarketDealEventKind,
    priceMinor: Number(row.price_minor),
    benchmarkMedianMinor: optNum(row.benchmark_median_minor),
    discountPct: optNum(row.discount_pct),
    dedupeSignature: String(row.dedupe_signature),
    aiStatus: String(row.ai_status) as MarketAiEvalStatus,
    aiScore: optNum(row.ai_score),
    aiRealPriceMinor: optNum(row.ai_real_price_minor),
    aiCondition: optStr(row.ai_condition),
    aiRiskFlags: Array.isArray(row.ai_risk_flags) ? row.ai_risk_flags.map(String) : [],
    aiSummary: optStr(row.ai_summary),
    actionStatus: String(row.action_status) as MarketDealActionStatus,
    inquiredConversationId: optStr(row.inquired_conversation_id),
    convertedProductId: optStr(row.converted_product_id),
    createdAt: iso(row.created_at),
  };
}

function mapInquireLogRow(row: Record<string, unknown>): MarketInquireLogRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    accountId: optStr(row.account_id),
    ruleId: optStr(row.rule_id),
    dealEventId: optStr(row.deal_event_id),
    marketItemId: optStr(row.market_item_id),
    externalItemId: String(row.external_item_id),
    sellerRef: String(row.seller_ref),
    conversationId: optStr(row.conversation_id),
    externalConversationRef: optStr(row.external_conversation_ref),
    triggerSource: String(row.trigger_source) as MarketInquireTriggerSource,
    messageText: String(row.message_text),
    status: String(row.status) as 'sent' | 'failed',
    errorCode: optStr(row.error_code),
    errorMessage: optStr(row.error_message),
    createdAt: iso(row.created_at),
  };
}

export class PostgresMarketRepository implements MarketRepository {
  constructor(private readonly pool: Pool) {}

  async getAccountPolicy(accountId: string): Promise<AccountMarketPolicy> {
    const result = await this.pool.query(
      `select id, allow_market_scan, market_cooldown_until, market_last_scan_at,
              market_proxy_url_ciphertext is not null as has_proxy, market_proxy_masked
         from accounts.accounts where id = $1`,
      [accountId],
    );
    const row = result.rows[0];
    if (!row) return { accountId, allowMarketScan: false, hasProxy: false };
    return {
      accountId: String(row.id),
      allowMarketScan: Boolean(row.allow_market_scan),
      marketCooldownUntil: optIso(row.market_cooldown_until),
      marketLastScanAt: optIso(row.market_last_scan_at),
      hasProxy: Boolean(row.has_proxy),
      proxyMasked: optStr(row.market_proxy_masked),
    };
  }

  async getAccountProxyCiphertext(accountId: string): Promise<string | undefined> {
    const result = await this.pool.query(
      `select market_proxy_url_ciphertext from accounts.accounts where id = $1`,
      [accountId],
    );
    return optStr(result.rows[0]?.market_proxy_url_ciphertext);
  }

  async updateAccountPolicy(accountId: string, patch: UpdateAccountMarketPolicyPatch): Promise<AccountMarketPolicy> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [accountId];
    if (patch.allowMarketScan !== undefined) {
      params.push(patch.allowMarketScan);
      sets.push(`allow_market_scan = $${params.length}`);
    }
    if (patch.marketCooldownUntil !== undefined) {
      params.push(patch.marketCooldownUntil);
      sets.push(`market_cooldown_until = $${params.length}::timestamptz`);
    }
    if (patch.marketLastScanAt !== undefined) {
      params.push(patch.marketLastScanAt);
      sets.push(`market_last_scan_at = $${params.length}::timestamptz`);
    }
    if (patch.proxyUrlCiphertext !== undefined) {
      params.push(patch.proxyUrlCiphertext);
      sets.push(`market_proxy_url_ciphertext = $${params.length}`);
    }
    if (patch.proxyMasked !== undefined) {
      params.push(patch.proxyMasked);
      sets.push(`market_proxy_masked = $${params.length}`);
    }
    const result = await this.pool.query(
      `update accounts.accounts set ${sets.join(', ')} where id = $1
        returning id, allow_market_scan, market_cooldown_until, market_last_scan_at,
                  market_proxy_url_ciphertext is not null as has_proxy, market_proxy_masked`,
      params,
    );
    const row = result.rows[0];
    if (!row) return { accountId, allowMarketScan: false, hasProxy: false };
    return {
      accountId: String(row.id),
      allowMarketScan: Boolean(row.allow_market_scan),
      marketCooldownUntil: optIso(row.market_cooldown_until),
      marketLastScanAt: optIso(row.market_last_scan_at),
      hasProxy: Boolean(row.has_proxy),
      proxyMasked: optStr(row.market_proxy_masked),
    };
  }

  async pauseRulesForAccount(accountId: string, reason: string): Promise<number> {
    const result = await this.pool.query(
      `update market.watch_rules set enabled = false, last_status = 'paused_risk', last_error = $2, updated_at = now()
        where monitor_account_id = $1 and enabled = true`,
      [accountId, reason.slice(0, 500)],
    );
    return result.rowCount ?? 0;
  }

  async detachAccountFromRules(accountId: string): Promise<number> {
    const result = await this.pool.query(
      `update market.watch_rules set monitor_account_id = null, enabled = false, last_status = 'account_removed', updated_at = now()
        where monitor_account_id = $1`,
      [accountId],
    );
    return result.rowCount ?? 0;
  }

  async createRule(input: CreateMarketWatchRuleRow): Promise<MarketWatchRuleRecord> {
    const result = await this.pool.query(
      `insert into market.watch_rules
        (admin_id, monitor_account_id, name, rule_type, enabled, query_keyword, exclude_keywords, target_item_id,
         min_price_minor, max_price_minor, discount_threshold_pct, city_filter, free_shipping_only, personal_seller_only,
         poll_interval_seconds, night_slowdown_enabled, ai_filter_enabled, ai_min_score, ai_custom_criteria,
         action_mode, inquire_template, inquire_max_per_day, next_run_at)
       values ($1,$2,$3,$4,$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::timestamptz)
       returning *`,
      [
        input.adminId, input.monitorAccountId, input.name, input.ruleType, input.enabled,
        input.queryKeyword ?? null, input.excludeKeywords, input.targetItemId ?? null,
        input.minPriceMinor ?? null, input.maxPriceMinor ?? null, input.discountThresholdPct ?? null,
        input.cityFilter ?? null, input.freeShippingOnly, input.personalSellerOnly,
        input.pollIntervalSeconds, input.nightSlowdownEnabled, input.aiFilterEnabled, input.aiMinScore,
        input.aiCustomCriteria ?? null, input.actionMode, input.inquireTemplate ?? null, input.inquireMaxPerDay,
        input.nextRunAt,
      ],
    );
    return mapRuleRow(result.rows[0]);
  }

  async listRules(adminId: string, query: { enabled?: boolean } = {}): Promise<MarketWatchRuleRecord[]> {
    const result = await this.pool.query(
      `select * from market.watch_rules
        where admin_id = $1 and ($2::boolean is null or enabled = $2::boolean)
        order by updated_at desc`,
      [adminId, query.enabled ?? null],
    );
    return result.rows.map(mapRuleRow);
  }

  async getRule(adminId: string, ruleId: string): Promise<MarketWatchRuleRecord | undefined> {
    const result = await this.pool.query(`select * from market.watch_rules where id = $1 and admin_id = $2`, [ruleId, adminId]);
    return result.rows[0] ? mapRuleRow(result.rows[0]) : undefined;
  }

  async listDueRules(limit: number, now = new Date().toISOString()): Promise<MarketWatchRuleRecord[]> {
    const result = await this.pool.query(
      `select * from market.watch_rules
        where enabled = true and monitor_account_id is not null and next_run_at <= $1::timestamptz
        order by next_run_at asc
        limit $2`,
      [now, Math.max(1, Math.min(50, Math.trunc(limit)))],
    );
    return result.rows.map(mapRuleRow);
  }

  async updateRule(adminId: string, ruleId: string, patch: UpdateMarketWatchRuleRow): Promise<MarketWatchRuleRecord | undefined> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [ruleId, adminId];
    const push = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.monitorAccountId !== undefined) push('monitor_account_id', patch.monitorAccountId, '::uuid');
    if (patch.name !== undefined) push('name', patch.name);
    if (patch.enabled !== undefined) push('enabled', patch.enabled);
    if (patch.queryKeyword !== undefined) push('query_keyword', patch.queryKeyword);
    if (patch.excludeKeywords !== undefined) push('exclude_keywords', patch.excludeKeywords, '::text[]');
    if (patch.targetItemId !== undefined) push('target_item_id', patch.targetItemId);
    if (patch.minPriceMinor !== undefined) push('min_price_minor', patch.minPriceMinor);
    if (patch.maxPriceMinor !== undefined) push('max_price_minor', patch.maxPriceMinor);
    if (patch.discountThresholdPct !== undefined) push('discount_threshold_pct', patch.discountThresholdPct);
    if (patch.cityFilter !== undefined) push('city_filter', patch.cityFilter);
    if (patch.freeShippingOnly !== undefined) push('free_shipping_only', patch.freeShippingOnly);
    if (patch.personalSellerOnly !== undefined) push('personal_seller_only', patch.personalSellerOnly);
    if (patch.pollIntervalSeconds !== undefined) push('poll_interval_seconds', patch.pollIntervalSeconds);
    if (patch.nightSlowdownEnabled !== undefined) push('night_slowdown_enabled', patch.nightSlowdownEnabled);
    if (patch.aiFilterEnabled !== undefined) push('ai_filter_enabled', patch.aiFilterEnabled);
    if (patch.aiMinScore !== undefined) push('ai_min_score', patch.aiMinScore);
    if (patch.aiCustomCriteria !== undefined) push('ai_custom_criteria', patch.aiCustomCriteria);
    if (patch.actionMode !== undefined) push('action_mode', patch.actionMode);
    if (patch.inquireTemplate !== undefined) push('inquire_template', patch.inquireTemplate);
    if (patch.inquireMaxPerDay !== undefined) push('inquire_max_per_day', patch.inquireMaxPerDay);
    if (patch.nextRunAt !== undefined) push('next_run_at', patch.nextRunAt, '::timestamptz');

    const result = await this.pool.query(
      `update market.watch_rules set ${sets.join(', ')} where id = $1 and admin_id = $2 returning *`,
      params,
    );
    return result.rows[0] ? mapRuleRow(result.rows[0]) : undefined;
  }

  async recordRuleRunResult(ruleId: string, input: { status: string; error?: string; nextRunAt: string; consecutiveFailures: number; ranAt: string }): Promise<void> {
    await this.pool.query(
      `update market.watch_rules
          set last_run_at = $2::timestamptz,
              last_status = $3,
              last_error = $4,
              next_run_at = $5::timestamptz,
              consecutive_failures = $6,
              updated_at = now()
        where id = $1`,
      [ruleId, input.ranAt, input.status, input.error?.slice(0, 500) ?? null, input.nextRunAt, input.consecutiveFailures],
    );
  }

  async deleteRule(adminId: string, ruleId: string): Promise<boolean> {
    const result = await this.pool.query(`delete from market.watch_rules where id = $1 and admin_id = $2`, [ruleId, adminId]);
    return (result.rowCount ?? 0) === 1;
  }

  async upsertObservedItem(input: UpsertMarketItemRow) {
    const now = input.observedAt ?? new Date().toISOString();
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const existingResult = await client.query(
        `select * from market.items where admin_id = $1 and external_item_id = $2 for update`,
        [input.adminId, input.externalItemId],
      );
      const existing = existingResult.rows[0] ? mapItemRow(existingResult.rows[0]) : undefined;

      if (!existing) {
        const inserted = await client.query(
          `insert into market.items
            (admin_id, external_item_id, title, description, category_id, image_urls, item_url,
             current_price_minor, initial_price_minor, lowest_price_minor, highest_price_minor, price_change_count,
             status, want_count, browse_count, seller_ref, seller_nickname, seller_city, seller_credit_label,
             seller_sold_count, seller_item_count, seller_good_remark_count, seller_bad_remark_count,
             xianyu_published_at, first_seen_at, last_seen_at, last_detail_fetched_at)
           values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$8,$8,$8,0,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::timestamptz,$21::timestamptz,$21::timestamptz,$22::timestamptz)
           returning *`,
          [
            input.adminId, input.externalItemId, input.title, input.description ?? null, input.categoryId ?? null,
            JSON.stringify(input.imageUrls), input.itemUrl, input.currentPriceMinor, input.status,
            input.wantCount ?? null, input.browseCount ?? null, input.sellerRef ?? null, input.sellerNickname ?? null,
            input.sellerCity ?? null, input.sellerCreditLabel ?? null, input.sellerSoldCount ?? null,
            input.sellerItemCount ?? null, input.sellerGoodRemarkCount ?? null, input.sellerBadRemarkCount ?? null,
            input.xianyuPublishedAt ?? null, now, input.detailFetched ? now : null,
          ],
        );
        const item = mapItemRow(inserted.rows[0]);
        await client.query(
          `insert into market.price_snapshots
            (market_item_id, rule_id, price_minor, previous_price_minor, status, want_count, browse_count, change_kind, observed_at)
           values ($1,$2,$3,null,$4,$5,$6,'initial',$7::timestamptz)`,
          [item.id, input.ruleId ?? null, item.currentPriceMinor, item.status, item.wantCount ?? null, item.browseCount ?? null, now],
        );
        await client.query('commit');
        return { item, changeKind: 'initial' as const, snapshotWritten: true };
      }

      const previousPriceMinor = existing.currentPriceMinor;
      const previousStatus = existing.status;
      const priceChanged = input.currentPriceMinor !== existing.currentPriceMinor;
      const statusChanged = input.status !== existing.status;

      const latestSnap = await client.query(
        `select observed_at from market.price_snapshots where market_item_id = $1 order by observed_at desc limit 1`,
        [existing.id],
      );
      const lastSnapMs = latestSnap.rows[0] ? Date.parse(iso(latestSnap.rows[0].observed_at)) : 0;
      const periodicDue = !lastSnapMs || Date.parse(now) - lastSnapMs >= 24 * 60 * 60 * 1000;

      let changeKind: MarketSnapshotChangeKind | undefined;
      if (priceChanged) changeKind = input.currentPriceMinor < existing.currentPriceMinor ? 'price_drop' : 'price_rise';
      else if (statusChanged) changeKind = 'status_change';
      else if (periodicDue) changeKind = 'periodic';

      const updatedResult = await client.query(
        `update market.items
            set title = coalesce(nullif($2, ''), title),
                description = coalesce($3, description),
                category_id = coalesce($4, category_id),
                image_urls = case when jsonb_array_length($5::jsonb) > 0 then $5::jsonb else image_urls end,
                current_price_minor = $6,
                lowest_price_minor = least(lowest_price_minor, $6),
                highest_price_minor = greatest(highest_price_minor, $6),
                price_change_count = price_change_count + $7,
                status = $8,
                want_count = coalesce($9, want_count),
                browse_count = coalesce($10, browse_count),
                seller_ref = coalesce($11, seller_ref),
                seller_nickname = coalesce($12, seller_nickname),
                seller_city = coalesce($13, seller_city),
                seller_credit_label = coalesce($14, seller_credit_label),
                seller_sold_count = coalesce($15, seller_sold_count),
                seller_item_count = coalesce($16, seller_item_count),
                seller_good_remark_count = coalesce($17, seller_good_remark_count),
                seller_bad_remark_count = coalesce($18, seller_bad_remark_count),
                xianyu_published_at = coalesce($19::timestamptz, xianyu_published_at),
                last_seen_at = $20::timestamptz,
                last_detail_fetched_at = coalesce($21::timestamptz, last_detail_fetched_at)
          where id = $1
          returning *`,
        [
          existing.id, input.title, input.description ?? null, input.categoryId ?? null, JSON.stringify(input.imageUrls),
          input.currentPriceMinor, priceChanged ? 1 : 0, input.status,
          input.wantCount ?? null, input.browseCount ?? null, input.sellerRef ?? null, input.sellerNickname ?? null,
          input.sellerCity ?? null, input.sellerCreditLabel ?? null, input.sellerSoldCount ?? null,
          input.sellerItemCount ?? null, input.sellerGoodRemarkCount ?? null, input.sellerBadRemarkCount ?? null,
          input.xianyuPublishedAt ?? null, now, input.detailFetched ? now : null,
        ],
      );
      const item = mapItemRow(updatedResult.rows[0]);

      if (changeKind) {
        await client.query(
          `insert into market.price_snapshots
            (market_item_id, rule_id, price_minor, previous_price_minor, status, want_count, browse_count, change_kind, observed_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz)`,
          [item.id, input.ruleId ?? null, item.currentPriceMinor, previousPriceMinor, item.status, item.wantCount ?? null, item.browseCount ?? null, changeKind, now],
        );
      }

      await client.query('commit');
      return { item, previousPriceMinor, previousStatus, changeKind, snapshotWritten: Boolean(changeKind) };
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async listItems(adminId: string, query: { keyword?: string; status?: MarketItemStatus; limit?: number } = {}): Promise<MarketItemRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const conditions = ['admin_id = $1'];
    const params: unknown[] = [adminId];
    if (query.status) {
      params.push(query.status);
      conditions.push(`status = $${params.length}`);
    }
    if (query.keyword?.trim()) {
      params.push(`%${query.keyword.trim()}%`);
      conditions.push(`(title ilike $${params.length} or coalesce(description,'') ilike $${params.length} or external_item_id ilike $${params.length})`);
    }
    params.push(limit);
    const result = await this.pool.query(
      `select * from market.items where ${conditions.join(' and ')} order by last_seen_at desc limit $${params.length}`,
      params,
    );
    return result.rows.map(mapItemRow);
  }

  async getItemById(adminId: string, itemId: string): Promise<MarketItemRecord | undefined> {
    const result = await this.pool.query(`select * from market.items where id = $1 and admin_id = $2`, [itemId, adminId]);
    return result.rows[0] ? mapItemRow(result.rows[0]) : undefined;
  }

  async getItemByExternalId(adminId: string, externalItemId: string): Promise<MarketItemRecord | undefined> {
    const result = await this.pool.query(`select * from market.items where admin_id = $1 and external_item_id = $2`, [adminId, externalItemId]);
    return result.rows[0] ? mapItemRow(result.rows[0]) : undefined;
  }

  async listPriceHistory(adminId: string, marketItemId: string, limit = 100): Promise<MarketPriceSnapshotRecord[]> {
    const result = await this.pool.query(
      `select s.*
         from market.price_snapshots s
         join market.items i on i.id = s.market_item_id
        where i.admin_id = $1 and s.market_item_id = $2
        order by s.observed_at asc
        limit $3`,
      [adminId, marketItemId, Math.max(1, Math.min(500, Math.trunc(limit)))],
    );
    return result.rows.map(mapSnapshotRow);
  }

  async recomputeBenchmarks(adminId: string, ruleId: string, now = new Date().toISOString()): Promise<MarketPriceBenchmarkRecord[]> {
    const rule = await this.getRule(adminId, ruleId);
    if (!rule) return [];
    const results: MarketPriceBenchmarkRecord[] = [];
    for (const windowDays of [7, 30] as const) {
      const cutoff = new Date(Date.parse(now) - windowDays * 86_400_000).toISOString();
      const agg = await this.pool.query(
        `with scoped as (
           select distinct i.id, i.current_price_minor, i.status
             from market.price_snapshots s
             join market.items i on i.id = s.market_item_id
            where s.rule_id = $1
              and i.admin_id = $2
              and s.observed_at >= $3::timestamptz
              and i.current_price_minor > 0
              and ($4::integer is null or i.current_price_minor >= $4::integer)
              and not exists (
                select 1 from market.deal_events d
                 where d.rule_id = $1 and d.market_item_id = i.id and d.ai_status = 'rejected'
              )
         )
         select
           count(*)::int as sample_count,
           round((percentile_cont(0.5) within group (order by current_price_minor) filter (where status = 'active')))::int as active_median_minor,
           round((percentile_cont(0.25) within group (order by current_price_minor) filter (where status = 'active')))::int as active_p25_minor,
           round((percentile_cont(0.1) within group (order by current_price_minor) filter (where status = 'active')))::int as active_p10_minor,
           round((percentile_cont(0.5) within group (order by current_price_minor) filter (where status = 'sold_or_removed')))::int as sold_median_minor,
           min(current_price_minor)::int as min_observed_minor,
           max(current_price_minor)::int as max_observed_minor
         from scoped`,
        [ruleId, adminId, cutoff, rule.minPriceMinor ?? null],
      );
      const row = agg.rows[0] ?? {};
      const upserted = await this.pool.query(
        `insert into market.price_benchmarks
          (admin_id, rule_id, window_days, sample_count, active_median_minor, active_p25_minor, active_p10_minor, sold_median_minor, min_observed_minor, max_observed_minor, computed_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)
         on conflict (rule_id, window_days) do update set
           sample_count = excluded.sample_count,
           active_median_minor = excluded.active_median_minor,
           active_p25_minor = excluded.active_p25_minor,
           active_p10_minor = excluded.active_p10_minor,
           sold_median_minor = excluded.sold_median_minor,
           min_observed_minor = excluded.min_observed_minor,
           max_observed_minor = excluded.max_observed_minor,
           computed_at = excluded.computed_at
         returning *`,
        [
          adminId, ruleId, windowDays, Number(row.sample_count ?? 0),
          optNum(row.active_median_minor) ?? null,
          optNum(row.active_p25_minor) ?? null,
          optNum(row.active_p10_minor) ?? null,
          optNum(row.sold_median_minor) ?? null,
          optNum(row.min_observed_minor) ?? null,
          optNum(row.max_observed_minor) ?? null,
          now,
        ],
      );
      results.push(mapBenchmarkRow(upserted.rows[0]));
    }
    return results;
  }

  async getBenchmarks(adminId: string, ruleId: string): Promise<MarketPriceBenchmarkRecord[]> {
    const result = await this.pool.query(
      `select * from market.price_benchmarks where admin_id = $1 and rule_id = $2 order by window_days asc`,
      [adminId, ruleId],
    );
    return result.rows.map(mapBenchmarkRow);
  }

  async createDealEvent(input: CreateMarketDealEventRow): Promise<{ deal: MarketDealEventRecord; deduplicated: boolean }> {
    const inserted = await this.pool.query(
      `insert into market.deal_events
        (admin_id, rule_id, market_item_id, event_kind, price_minor, benchmark_median_minor, discount_pct,
         dedupe_signature, ai_status, ai_score, ai_real_price_minor, ai_condition, ai_risk_flags, ai_summary, action_status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::text[],$14,$15)
       on conflict (rule_id, market_item_id, dedupe_signature) do nothing
       returning *`,
      [
        input.adminId, input.ruleId, input.marketItemId, input.eventKind, input.priceMinor,
        input.benchmarkMedianMinor ?? null, input.discountPct ?? null, input.dedupeSignature,
        input.aiStatus, input.aiScore ?? null, input.aiRealPriceMinor ?? null, input.aiCondition ?? null,
        input.aiRiskFlags, input.aiSummary ?? null, input.actionStatus,
      ],
    );
    if (inserted.rows[0]) {
      const enriched = await this.getDealEvent(input.adminId, String(inserted.rows[0].id));
      return { deal: enriched ?? mapDealRow(inserted.rows[0]), deduplicated: false };
    }
    const existing = await this.pool.query(
      `select id from market.deal_events where rule_id = $1 and market_item_id = $2 and dedupe_signature = $3`,
      [input.ruleId, input.marketItemId, input.dedupeSignature],
    );
    const enriched = existing.rows[0] ? await this.getDealEvent(input.adminId, String(existing.rows[0].id)) : undefined;
    if (!enriched) throw new Error('DEAL_EVENT_LOOKUP_FAILED');
    return { deal: enriched, deduplicated: true };
  }

  async listDealEvents(adminId: string, query: { ruleId?: string; aiStatus?: MarketAiEvalStatus; limit?: number; since?: string } = {}): Promise<MarketDealEventRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const conditions = ['d.admin_id = $1'];
    const params: unknown[] = [adminId];
    if (query.ruleId) {
      params.push(query.ruleId);
      conditions.push(`d.rule_id = $${params.length}`);
    }
    if (query.aiStatus) {
      params.push(query.aiStatus);
      conditions.push(`d.ai_status = $${params.length}`);
    }
    if (query.since) {
      params.push(query.since);
      conditions.push(`d.created_at >= $${params.length}::timestamptz`);
    }
    params.push(limit);
    const result = await this.pool.query(
      `select d.*, r.name as rule_name, row_to_json(i.*) as item_json
         from market.deal_events d
         left join market.watch_rules r on r.id = d.rule_id
         join market.items i on i.id = d.market_item_id
        where ${conditions.join(' and ')}
        order by d.created_at desc
        limit $${params.length}`,
      params,
    );
    return result.rows.map((row) => mapDealRow(row, row.item_json ? mapItemRow(row.item_json as Record<string, unknown>) : undefined));
  }

  async getDealEvent(adminId: string, dealId: string): Promise<MarketDealEventRecord | undefined> {
    const result = await this.pool.query(
      `select d.*, r.name as rule_name, row_to_json(i.*) as item_json
         from market.deal_events d
         left join market.watch_rules r on r.id = d.rule_id
         join market.items i on i.id = d.market_item_id
        where d.id = $1 and d.admin_id = $2`,
      [dealId, adminId],
    );
    const row = result.rows[0];
    return row ? mapDealRow(row, row.item_json ? mapItemRow(row.item_json as Record<string, unknown>) : undefined) : undefined;
  }

  async updateDealEvent(adminId: string, dealId: string, patch: Partial<Pick<MarketDealEventRecord, 'aiStatus' | 'aiScore' | 'aiRealPriceMinor' | 'aiCondition' | 'aiRiskFlags' | 'aiSummary' | 'actionStatus' | 'inquiredConversationId' | 'convertedProductId'>>): Promise<MarketDealEventRecord | undefined> {
    const sets: string[] = [];
    const params: unknown[] = [dealId, adminId];
    const push = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.aiStatus !== undefined) push('ai_status', patch.aiStatus);
    if (patch.aiScore !== undefined) push('ai_score', patch.aiScore);
    if (patch.aiRealPriceMinor !== undefined) push('ai_real_price_minor', patch.aiRealPriceMinor);
    if (patch.aiCondition !== undefined) push('ai_condition', patch.aiCondition);
    if (patch.aiRiskFlags !== undefined) push('ai_risk_flags', patch.aiRiskFlags, '::text[]');
    if (patch.aiSummary !== undefined) push('ai_summary', patch.aiSummary);
    if (patch.actionStatus !== undefined) push('action_status', patch.actionStatus);
    if (patch.inquiredConversationId !== undefined) push('inquired_conversation_id', patch.inquiredConversationId, '::uuid');
    if (patch.convertedProductId !== undefined) push('converted_product_id', patch.convertedProductId, '::uuid');
    if (sets.length === 0) return this.getDealEvent(adminId, dealId);
    const result = await this.pool.query(
      `update market.deal_events set ${sets.join(', ')} where id = $1 and admin_id = $2 returning id`,
      params,
    );
    return result.rows[0] ? this.getDealEvent(adminId, dealId) : undefined;
  }

  async createInquireLog(input: CreateMarketInquireLogRow): Promise<MarketInquireLogRecord> {
    const result = await this.pool.query(
      `insert into market.inquire_logs
        (admin_id, account_id, rule_id, deal_event_id, market_item_id, external_item_id, seller_ref,
         conversation_id, external_conversation_ref, trigger_source, message_text, status, error_code, error_message, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,coalesce($15::timestamptz, now()))
       returning *`,
      [
        input.adminId,
        input.accountId ?? null,
        input.ruleId ?? null,
        input.dealEventId ?? null,
        input.marketItemId ?? null,
        input.externalItemId,
        input.sellerRef,
        input.conversationId ?? null,
        input.externalConversationRef ?? null,
        input.triggerSource,
        input.messageText,
        input.status,
        input.errorCode ?? null,
        input.errorMessage ?? null,
        input.createdAt ?? null,
      ],
    );
    return mapInquireLogRow(result.rows[0]);
  }

  async listInquireLogs(adminId: string, query: { ruleId?: string; dealEventId?: string; limit?: number } = {}): Promise<MarketInquireLogRecord[]> {
    const limit = Math.max(1, Math.min(200, Math.trunc(query.limit ?? 50)));
    const conditions = ['admin_id = $1'];
    const params: unknown[] = [adminId];
    if (query.ruleId) {
      params.push(query.ruleId);
      conditions.push(`rule_id = $${params.length}`);
    }
    if (query.dealEventId) {
      params.push(query.dealEventId);
      conditions.push(`deal_event_id = $${params.length}`);
    }
    params.push(limit);
    const result = await this.pool.query(
      `select * from market.inquire_logs where ${conditions.join(' and ')} order by created_at desc limit $${params.length}`,
      params,
    );
    return result.rows.map(mapInquireLogRow);
  }

  async countSentInquiriesSince(input: { adminId: string; ruleId?: string; accountId?: string; sellerRef?: string; sinceIso: string }): Promise<number> {
    const conditions = ['admin_id = $1', `status = 'sent'`, 'created_at >= $2::timestamptz'];
    const params: unknown[] = [input.adminId, input.sinceIso];
    if (input.ruleId) {
      params.push(input.ruleId);
      conditions.push(`rule_id = $${params.length}`);
    }
    if (input.accountId) {
      params.push(input.accountId);
      conditions.push(`account_id = $${params.length}`);
    }
    if (input.sellerRef) {
      params.push(input.sellerRef);
      conditions.push(`seller_ref = $${params.length}`);
    }
    const result = await this.pool.query(
      `select count(*)::int as cnt from market.inquire_logs where ${conditions.join(' and ')}`,
      params,
    );
    return Number(result.rows[0]?.cnt ?? 0);
  }
}
