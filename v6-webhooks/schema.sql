-- One row per long-running job. status only moves forward: queued → running → succeeded | failed | canceled.
CREATE TABLE IF NOT EXISTS jobs (
  id            uuid PRIMARY KEY,
  status        text NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'canceled')),
  prediction_id text UNIQUE,
  output_keys   text[],          -- S3 keys of our copy of the output
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);

-- What the reconciler scans every 5 minutes
CREATE INDEX IF NOT EXISTS jobs_running_idx ON jobs (started_at) WHERE status = 'running';

-- Every webhook-id we have applied. Replicate only retries for about a minute,
-- so rows older than a few days can be deleted by a nightly job.
CREATE TABLE IF NOT EXISTS webhook_events (
  id          text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);
