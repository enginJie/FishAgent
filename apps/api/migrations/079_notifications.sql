CREATE SCHEMA IF NOT EXISTS notifications;

CREATE TABLE IF NOT EXISTS notifications.channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('wecom_app', 'hermes_inbox', 'webhook')),
  enabled boolean NOT NULL DEFAULT true,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  secret_ciphertext text NULL,
  event_types text[] NOT NULL DEFAULT '{}',
  account_ids uuid[] NULL,
  quiet_hours_json jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_channels_admin_enabled_idx
  ON notifications.channels (admin_id, enabled, kind);

CREATE TABLE IF NOT EXISTS notifications.deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES notifications.channels(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  dedupe_key text NOT NULL,
  title text NOT NULL,
  body_markdown text NOT NULL,
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'consumed', 'failed', 'suppressed')),
  attempt_count integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text NULL,
  provider_message_id text NULL,
  consumed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS notifications_deliveries_dedupe_uidx
  ON notifications.deliveries (channel_id, dedupe_key);
CREATE INDEX IF NOT EXISTS notifications_deliveries_poll_idx
  ON notifications.deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');
CREATE INDEX IF NOT EXISTS notifications_deliveries_inbox_idx
  ON notifications.deliveries (admin_id, channel_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_deliveries_retention_idx
  ON notifications.deliveries (created_at);
