CREATE SCHEMA IF NOT EXISTS market;

ALTER TABLE accounts.accounts
  ADD COLUMN IF NOT EXISTS allow_market_scan boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS market_cooldown_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS market_last_scan_at timestamptz NULL;

CREATE TABLE IF NOT EXISTS market.watch_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  monitor_account_id uuid NULL REFERENCES accounts.accounts(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 100),
  rule_type text NOT NULL CHECK (rule_type IN ('keyword_search', 'item_watch')),
  enabled boolean NOT NULL DEFAULT true,
  query_keyword text NULL,
  exclude_keywords text[] NOT NULL DEFAULT '{}',
  target_item_id text NULL,
  min_price_minor integer NULL CHECK (min_price_minor IS NULL OR min_price_minor >= 0),
  max_price_minor integer NULL CHECK (max_price_minor IS NULL OR max_price_minor >= 0),
  discount_threshold_pct numeric(5,2) NULL CHECK (discount_threshold_pct IS NULL OR (discount_threshold_pct > 0 AND discount_threshold_pct < 95)),
  city_filter text NULL,
  free_shipping_only boolean NOT NULL DEFAULT false,
  personal_seller_only boolean NOT NULL DEFAULT true,
  poll_interval_seconds integer NOT NULL DEFAULT 420 CHECK (poll_interval_seconds BETWEEN 180 AND 86400),
  night_slowdown_enabled boolean NOT NULL DEFAULT true,
  ai_filter_enabled boolean NOT NULL DEFAULT true,
  ai_min_score integer NOT NULL DEFAULT 70 CHECK (ai_min_score BETWEEN 0 AND 100),
  ai_custom_criteria text NULL,
  action_mode text NOT NULL DEFAULT 'notify_only' CHECK (action_mode IN ('notify_only', 'notify_and_inquire')),
  inquire_template text NULL,
  inquire_max_per_day integer NOT NULL DEFAULT 3 CHECK (inquire_max_per_day BETWEEN 0 AND 20),
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_run_at timestamptz NULL,
  last_status text NULL,
  last_error text NULL,
  consecutive_failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (rule_type = 'keyword_search' AND query_keyword IS NOT NULL AND char_length(trim(query_keyword)) >= 1)
    OR (rule_type = 'item_watch' AND target_item_id IS NOT NULL AND char_length(trim(target_item_id)) >= 4)
  )
);

CREATE INDEX IF NOT EXISTS market_watch_rules_schedule_idx
  ON market.watch_rules (enabled, next_run_at)
  WHERE enabled = true;
CREATE INDEX IF NOT EXISTS market_watch_rules_admin_idx
  ON market.watch_rules (admin_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS market.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  external_item_id text NOT NULL,
  title text NOT NULL,
  description text NULL,
  category_id text NULL,
  image_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  item_url text NOT NULL,
  current_price_minor integer NOT NULL,
  initial_price_minor integer NOT NULL,
  lowest_price_minor integer NOT NULL,
  highest_price_minor integer NOT NULL,
  price_change_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sold_or_removed', 'unknown')),
  want_count integer NULL,
  browse_count integer NULL,
  seller_ref text NULL,
  seller_nickname text NULL,
  seller_city text NULL,
  seller_credit_label text NULL,
  seller_sold_count integer NULL,
  seller_item_count integer NULL,
  seller_good_remark_count integer NULL,
  seller_bad_remark_count integer NULL,
  xianyu_published_at timestamptz NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_detail_fetched_at timestamptz NULL,
  UNIQUE (admin_id, external_item_id)
);

CREATE INDEX IF NOT EXISTS market_items_admin_seen_idx
  ON market.items (admin_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS market.price_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  market_item_id uuid NOT NULL REFERENCES market.items(id) ON DELETE CASCADE,
  rule_id uuid NULL REFERENCES market.watch_rules(id) ON DELETE SET NULL,
  price_minor integer NOT NULL,
  previous_price_minor integer NULL,
  status text NOT NULL CHECK (status IN ('active', 'sold_or_removed', 'unknown')),
  want_count integer NULL,
  browse_count integer NULL,
  change_kind text NOT NULL CHECK (change_kind IN ('initial', 'price_drop', 'price_rise', 'status_change', 'periodic')),
  observed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS market_price_snapshots_item_time_idx
  ON market.price_snapshots (market_item_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS market_price_snapshots_rule_time_idx
  ON market.price_snapshots (rule_id, observed_at DESC);

CREATE TABLE IF NOT EXISTS market.price_benchmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES market.watch_rules(id) ON DELETE CASCADE,
  window_days integer NOT NULL CHECK (window_days IN (7, 30)),
  sample_count integer NOT NULL,
  active_median_minor integer NULL,
  active_p25_minor integer NULL,
  active_p10_minor integer NULL,
  sold_median_minor integer NULL,
  min_observed_minor integer NULL,
  max_observed_minor integer NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, window_days)
);

CREATE TABLE IF NOT EXISTS market.deal_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  rule_id uuid NOT NULL REFERENCES market.watch_rules(id) ON DELETE CASCADE,
  market_item_id uuid NOT NULL REFERENCES market.items(id) ON DELETE CASCADE,
  event_kind text NOT NULL CHECK (event_kind IN ('new_low_price', 'price_drop', 'below_benchmark')),
  price_minor integer NOT NULL,
  benchmark_median_minor integer NULL,
  discount_pct numeric(5,2) NULL,
  dedupe_signature text NOT NULL,
  ai_status text NOT NULL DEFAULT 'skipped' CHECK (ai_status IN ('skipped', 'passed', 'rejected', 'error')),
  ai_score integer NULL,
  ai_real_price_minor integer NULL,
  ai_condition text NULL,
  ai_risk_flags text[] NOT NULL DEFAULT '{}',
  ai_summary text NULL,
  action_status text NOT NULL DEFAULT 'notified'
    CHECK (action_status IN ('filtered_out', 'notified', 'inquired', 'inquire_failed', 'dismissed', 'converted_draft')),
  inquired_conversation_id uuid NULL,
  converted_product_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_id, market_item_id, dedupe_signature)
);

CREATE INDEX IF NOT EXISTS market_deal_events_admin_time_idx
  ON market.deal_events (admin_id, created_at DESC);
