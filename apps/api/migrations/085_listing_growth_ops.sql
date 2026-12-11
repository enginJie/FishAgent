CREATE TABLE IF NOT EXISTS ops.listing_growth_policies (
  account_id uuid PRIMARY KEY REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  allow_polish boolean NOT NULL DEFAULT false,
  allow_price_step_down boolean NOT NULL DEFAULT false,
  execution_mode text NOT NULL DEFAULT 'approval_required' CHECK (execution_mode IN ('dry_run', 'approval_required', 'auto')),
  polish_window_start text NOT NULL DEFAULT '09:30',
  polish_window_end text NOT NULL DEFAULT '21:30',
  max_polish_per_day integer NOT NULL DEFAULT 15 CHECK (max_polish_per_day BETWEEN 0 AND 100),
  max_reprice_per_day integer NOT NULL DEFAULT 5 CHECK (max_reprice_per_day BETWEEN 0 AND 50),
  min_action_gap_seconds integer NOT NULL DEFAULT 30 CHECK (min_action_gap_seconds BETWEEN 15 AND 600),
  stale_days_threshold integer NOT NULL DEFAULT 7 CHECK (stale_days_threshold BETWEEN 1 AND 180),
  step_down_pct integer NOT NULL DEFAULT 3 CHECK (step_down_pct BETWEEN 1 AND 30),
  step_down_cooldown_hours integer NOT NULL DEFAULT 72 CHECK (step_down_cooldown_hours BETWEEN 12 AND 720),
  cooldown_until timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops.listing_metrics_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products.products(id) ON DELETE CASCADE,
  price_minor bigint NOT NULL,
  browse_count integer NULL,
  want_count integer NULL,
  status text NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS listing_metrics_product_time_idx
  ON ops.listing_metrics_snapshots (product_id, captured_at DESC);

CREATE TABLE IF NOT EXISTS ops.listing_action_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products.products(id) ON DELETE CASCADE,
  action_kind text NOT NULL CHECK (action_kind IN ('polish', 'price_step_down')),
  status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'approved', 'executing', 'executed', 'dry_run', 'rejected', 'failed', 'skipped')),
  before_price_minor bigint NULL,
  target_price_minor bigint NULL,
  hard_floor_minor bigint NULL,
  market_median_minor bigint NULL,
  reason text NOT NULL,
  error_code text NULL,
  error_message text NULL,
  approved_at timestamptz NULL,
  executed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS listing_action_jobs_admin_status_idx
  ON ops.listing_action_jobs (admin_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS listing_action_jobs_account_kind_time_idx
  ON ops.listing_action_jobs (account_id, action_kind, created_at DESC);
