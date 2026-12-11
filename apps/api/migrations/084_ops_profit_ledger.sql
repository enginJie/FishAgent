CREATE TABLE IF NOT EXISTS ops.ledger_settings (
  admin_id uuid PRIMARY KEY REFERENCES auth.admins(id) ON DELETE CASCADE,
  platform_fee_bps integer NOT NULL DEFAULT 60 CHECK (platform_fee_bps BETWEEN 0 AND 3000),
  default_physical_shipping_minor integer NOT NULL DEFAULT 1200 CHECK (default_physical_shipping_minor >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops.product_cost_profiles (
  product_id uuid PRIMARY KEY REFERENCES products.products(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  purchase_cost_minor integer NULL CHECK (purchase_cost_minor IS NULL OR purchase_cost_minor >= 0),
  refurbish_cost_minor integer NOT NULL DEFAULT 0 CHECK (refurbish_cost_minor >= 0),
  default_shipping_cost_minor integer NULL CHECK (default_shipping_cost_minor IS NULL OR default_shipping_cost_minor >= 0),
  quantity_on_hand integer NOT NULL DEFAULT 1 CHECK (quantity_on_hand >= 0),
  acquired_at timestamptz NULL,
  source_market_deal_id uuid NULL REFERENCES market.deal_events(id) ON DELETE SET NULL,
  source_note text NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS product_cost_profiles_account_idx
  ON ops.product_cost_profiles (account_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ops.coupon_batch_costs (
  batch_id uuid PRIMARY KEY REFERENCES coupons.coupon_batches(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  unit_cost_minor integer NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  supplier_note text NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops.order_ledger_entries (
  order_id uuid PRIMARY KEY REFERENCES orders.orders(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  order_no text NOT NULL,
  goods_kind text NOT NULL DEFAULT 'physical' CHECK (goods_kind IN ('physical', 'virtual')),
  gross_revenue_minor bigint NOT NULL DEFAULT 0,
  refund_minor bigint NOT NULL DEFAULT 0 CHECK (refund_minor >= 0),
  item_cost_minor bigint NOT NULL DEFAULT 0 CHECK (item_cost_minor >= 0),
  shipping_cost_minor bigint NOT NULL DEFAULT 0 CHECK (shipping_cost_minor >= 0),
  extra_cost_minor bigint NOT NULL DEFAULT 0 CHECK (extra_cost_minor >= 0),
  platform_fee_minor bigint NOT NULL DEFAULT 0 CHECK (platform_fee_minor >= 0),
  net_profit_minor bigint NOT NULL DEFAULT 0,
  cost_confidence text NOT NULL DEFAULT 'missing' CHECK (cost_confidence IN ('exact', 'estimated', 'missing')),
  manual_override boolean NOT NULL DEFAULT false,
  note text NULL,
  order_created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS order_ledger_admin_time_idx
  ON ops.order_ledger_entries (admin_id, order_created_at DESC, goods_kind);

CREATE INDEX IF NOT EXISTS order_ledger_account_time_idx
  ON ops.order_ledger_entries (account_id, order_created_at DESC);
