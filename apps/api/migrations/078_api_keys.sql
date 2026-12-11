CREATE TABLE IF NOT EXISTS auth.api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.admins(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT '{}',
  account_ids uuid[] NULL,
  rate_limit_rpm integer NOT NULL DEFAULT 120 CHECK (rate_limit_rpm BETWEEN 10 AND 1200),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  expires_at timestamptz NULL,
  last_used_at timestamptz NULL,
  last_used_ip text NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_api_keys_admin_status_idx
  ON auth.api_keys (admin_id, status, created_at DESC);
