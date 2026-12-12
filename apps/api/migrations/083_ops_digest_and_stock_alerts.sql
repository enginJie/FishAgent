CREATE TABLE IF NOT EXISTS ops.digest_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  cadence text NOT NULL DEFAULT 'daily' CHECK (cadence IN ('daily', 'weekly')),
  send_hour smallint NOT NULL DEFAULT 21 CHECK (send_hour BETWEEN 0 AND 23),
  send_minute smallint NOT NULL DEFAULT 30 CHECK (send_minute BETWEEN 0 AND 59),
  weekday smallint NULL CHECK (weekday IS NULL OR weekday BETWEEN 0 AND 6),
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  account_ids uuid[] NULL,
  stale_days_threshold integer NOT NULL DEFAULT 14 CHECK (stale_days_threshold BETWEEN 1 AND 365),
  low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 10000),
  last_sent_at timestamptz NULL,
  next_run_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digest_schedules_due_idx
  ON ops.digest_schedules (enabled, next_run_at)
  WHERE enabled = true;

CREATE TABLE IF NOT EXISTS ops.digest_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  schedule_id uuid NULL REFERENCES ops.digest_schedules(id) ON DELETE SET NULL,
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  summary_json jsonb NOT NULL,
  markdown_body text NOT NULL,
  delivery_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS digest_runs_admin_created_idx
  ON ops.digest_runs (admin_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ops.coupon_stock_alert_rules (
  batch_id uuid PRIMARY KEY REFERENCES coupons.coupon_batches(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold BETWEEN 0 AND 10000),
  low_days_threshold integer NOT NULL DEFAULT 3 CHECK (low_days_threshold BETWEEN 0 AND 90),
  cooldown_hours integer NOT NULL DEFAULT 12 CHECK (cooldown_hours BETWEEN 1 AND 168),
  last_alerted_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS coupon_stock_alert_rules_admin_idx
  ON ops.coupon_stock_alert_rules (admin_id, enabled);
