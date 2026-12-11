CREATE SCHEMA IF NOT EXISTS ops;

CREATE TABLE IF NOT EXISTS ops.buyer_risk_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  buyer_ref text NOT NULL,
  buyer_nickname text NULL,
  risk_level text NOT NULL CHECK (risk_level IN ('blacklist', 'greylist', 'vip')),
  block_auto_delivery boolean NOT NULL DEFAULT true,
  force_handoff boolean NOT NULL DEFAULT true,
  reason text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}'::text[],
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'refund_history', 'chat_risk', 'mcp')),
  hit_count integer NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
  last_hit_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS buyer_risk_entries_scope_ref_uq
  ON ops.buyer_risk_entries (
    admin_id,
    COALESCE(account_id, '00000000-0000-0000-0000-000000000000'::uuid),
    buyer_ref
  );

CREATE INDEX IF NOT EXISTS buyer_risk_entries_lookup_idx
  ON ops.buyer_risk_entries (admin_id, buyer_ref, risk_level);

CREATE INDEX IF NOT EXISTS buyer_risk_entries_admin_updated_idx
  ON ops.buyer_risk_entries (admin_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS ops.product_pricing_policies (
  product_id uuid PRIMARY KEY REFERENCES products.products(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts.accounts(id) ON DELETE CASCADE,
  goods_kind text NOT NULL DEFAULT 'physical' CHECK (goods_kind IN ('physical', 'virtual')),
  first_offer_floor_minor integer NULL CHECK (first_offer_floor_minor IS NULL OR first_offer_floor_minor >= 0),
  hard_floor_minor integer NULL CHECK (hard_floor_minor IS NULL OR hard_floor_minor >= 0),
  free_shipping_floor_minor integer NULL CHECK (free_shipping_floor_minor IS NULL OR free_shipping_floor_minor >= 0),
  aging_relax_enabled boolean NOT NULL DEFAULT false,
  aging_days_threshold integer NOT NULL DEFAULT 14 CHECK (aging_days_threshold BETWEEN 1 AND 365),
  aging_extra_discount_minor integer NOT NULL DEFAULT 0 CHECK (aging_extra_discount_minor >= 0),
  linked_market_rule_id uuid NULL REFERENCES market.watch_rules(id) ON DELETE SET NULL,
  negotiation_notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (hard_floor_minor IS NULL OR first_offer_floor_minor IS NULL OR hard_floor_minor <= first_offer_floor_minor)
);

CREATE INDEX IF NOT EXISTS product_pricing_policies_account_kind_idx
  ON ops.product_pricing_policies (account_id, goods_kind);
