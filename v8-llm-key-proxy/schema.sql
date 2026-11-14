-- The proxy's own database. Apps never connect to it.
CREATE TABLE IF NOT EXISTS app_keys (
  id                text PRIMARY KEY,
  app               text NOT NULL,
  hash              text NOT NULL UNIQUE,            -- sha256 of the secret; the secret is shown once
  models            text[] NOT NULL,
  max_output_tokens int NOT NULL DEFAULT 1024,
  rate_per_minute   int NOT NULL DEFAULT 60,
  daily_budget_usd  numeric(12, 6) NOT NULL,
  hourly_alert_usd  numeric(12, 6) NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- One row per key per UTC day. reserved = calls in flight at their worst-case cost.
CREATE TABLE IF NOT EXISTS key_spend (
  key_id       text NOT NULL REFERENCES app_keys(id),
  day          date NOT NULL,
  spent_usd    numeric(12, 6) NOT NULL DEFAULT 0,
  reserved_usd numeric(12, 6) NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);

CREATE TABLE IF NOT EXISTS key_charges (
  key_id text NOT NULL REFERENCES app_keys(id),
  usd    numeric(12, 6) NOT NULL,
  at     timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS key_charges_recent ON key_charges (key_id, at);

CREATE TABLE IF NOT EXISTS proxy_requests (
  id           bigserial PRIMARY KEY,
  key_id       text,
  model        text,
  status       int NOT NULL,
  reason       text NOT NULL,
  reserved_usd numeric(12, 6),
  cost_usd     numeric(12, 6),
  at           timestamptz NOT NULL
);
