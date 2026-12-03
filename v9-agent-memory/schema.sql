-- Agent memory in Postgres + pgvector. The agent never queries these tables: the memory service does.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS memories (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  user_id       text,                      -- NULL = a fact for the whole tenant (e.g. its refund policy)
  kind          text NOT NULL,             -- checked against the write policy before insert
  key           text,                      -- the subject: a new memory with the same key replaces the old one
  text          text NOT NULL,
  embedding     vector(1536) NOT NULL,     -- in the same row: deleting the memory deletes its vector
  created_at    timestamptz NOT NULL,
  expires_at    timestamptz,               -- every kind has a lifetime; the sweep deletes expired rows
  superseded_by text,
  superseded_at timestamptz
);

CREATE INDEX IF NOT EXISTS memories_embedding ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS memories_owner ON memories (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS memories_subject ON memories (tenant_id, user_id, kind, key) WHERE superseded_by IS NULL;
CREATE INDEX IF NOT EXISTS memories_expiry ON memories (expires_at);

-- Row-level security: every query sees only the tenant set in the transaction (app.tenant_id).
-- FORCE applies it to the table owner too. Superusers and BYPASSRLS roles still skip it: don't connect as one.
ALTER TABLE memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE memories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_only ON memories;
CREATE POLICY tenant_only ON memories
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Which tenants have memories, so the nightly sweep can visit each one under its own tenant setting
CREATE TABLE IF NOT EXISTS memory_tenants (
  tenant_id text PRIMARY KEY
);

-- Proof that a user was forgotten, without keeping who they were
CREATE TABLE IF NOT EXISTS forget_log (
  tenant_id    text NOT NULL,
  user_hash    text NOT NULL,              -- sha256 of the user id
  deleted_rows int NOT NULL,
  at           timestamptz NOT NULL
);
