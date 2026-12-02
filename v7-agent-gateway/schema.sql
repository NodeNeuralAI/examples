-- Run against EVERY database in DATABASES (npm run migrate does). The app tables are a stand-in for yours.
CREATE TABLE IF NOT EXISTS orders (
  id         bigint PRIMARY KEY,
  customer   text NOT NULL,
  status     text NOT NULL DEFAULT 'paid',
  total      numeric(12, 2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every call the agent made, what the gateway looked up, decided and did. Append-only for the agent roles.
CREATE TABLE IF NOT EXISTS agent_actions (
  id         bigserial PRIMARY KEY,
  call_id    text NOT NULL,
  tool       text NOT NULL,
  args       jsonb NOT NULL,
  reason     text,            -- the model's own explanation: useful when reading the log, never an input to the policy
  env        text,
  resource   text,
  effect     text,
  decision   text NOT NULL,
  why        text NOT NULL,
  preview    jsonb,
  outcome    text NOT NULL,
  error      text,
  at         timestamptz NOT NULL DEFAULT now()
);

-- Writes in production wait here until a person approves the exact change (npm run approvals).
CREATE TABLE IF NOT EXISTS agent_approvals (
  id          uuid PRIMARY KEY,
  call        jsonb NOT NULL,
  target      jsonb NOT NULL,
  preview     jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'expired')),
  approved_by text,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- The roles the gateway switches to (SET LOCAL ROLE) for one statement. NOLOGIN: nobody, the agent
-- included, can connect as them. The gateway's own login role must be a member of all three.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agent_read')  THEN CREATE ROLE agent_read  NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agent_write') THEN CREATE ROLE agent_write NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agent_admin') THEN CREATE ROLE agent_admin NOLOGIN; END IF;
END $$;

GRANT agent_read, agent_write, agent_admin TO CURRENT_USER;

REVOKE ALL ON orders, agent_actions, agent_approvals FROM agent_read, agent_write, agent_admin;
GRANT SELECT ON orders TO agent_read, agent_write, agent_admin;
GRANT INSERT, UPDATE ON orders TO agent_write, agent_admin;
-- The gateway's audit and approval tables are not for the agent at all.
