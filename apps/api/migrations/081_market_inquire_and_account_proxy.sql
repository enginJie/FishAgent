ALTER TABLE accounts.accounts
  ADD COLUMN IF NOT EXISTS market_proxy_url_ciphertext text NULL,
  ADD COLUMN IF NOT EXISTS market_proxy_masked text NULL;

CREATE TABLE IF NOT EXISTS market.inquire_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  account_id uuid NULL REFERENCES accounts.accounts(id) ON DELETE SET NULL,
  rule_id uuid NULL REFERENCES market.watch_rules(id) ON DELETE SET NULL,
  deal_event_id uuid NULL REFERENCES market.deal_events(id) ON DELETE SET NULL,
  market_item_id uuid NULL REFERENCES market.items(id) ON DELETE SET NULL,
  external_item_id text NOT NULL,
  seller_ref text NOT NULL,
  conversation_id uuid NULL,
  external_conversation_ref text NULL,
  trigger_source text NOT NULL CHECK (trigger_source IN ('auto_l2', 'manual_ui', 'mcp_hermes')),
  message_text text NOT NULL,
  status text NOT NULL CHECK (status IN ('sent', 'failed')),
  error_code text NULL,
  error_message text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS market_inquire_logs_admin_time_idx
  ON market.inquire_logs (admin_id, created_at DESC);

CREATE INDEX IF NOT EXISTS market_inquire_logs_seller_cooldown_idx
  ON market.inquire_logs (admin_id, seller_ref, created_at DESC)
  WHERE status = 'sent';

CREATE INDEX IF NOT EXISTS market_inquire_logs_rule_daily_idx
  ON market.inquire_logs (rule_id, created_at DESC)
  WHERE status = 'sent';
