import { createHash } from 'node:crypto';
import pg from 'pg';
import { cosine } from './embed.js';
import { score } from './memory.js';
import type { Memory, MemoryStore, Recalled, TenantDb } from './types.js';

const DAY = 86_400_000;
export const hashUser = (userId: string) => createHash('sha256').update(userId).digest('hex');

const toMemory = (r: any): Memory => ({
  id: r.id,
  tenantId: r.tenant_id,
  userId: r.user_id,
  kind: r.kind,
  key: r.key,
  text: r.text,
  embedding: typeof r.embedding === 'string' ? JSON.parse(r.embedding) : r.embedding,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  supersededBy: r.superseded_by,
  supersededAt: r.superseded_at,
});

// Recall: row-level security has already limited the table to this tenant
export const RECALL_SQL = `
WITH nearest AS (
  SELECT id, kind, text, created_at, embedding <=> $2::vector AS distance
    FROM memories
   WHERE (user_id = $1 OR user_id IS NULL)              -- this user, or tenant-wide facts
     AND superseded_by IS NULL                          -- only the newest version
     AND (expires_at IS NULL OR expires_at > $3)        -- expired facts never come back
   ORDER BY embedding <=> $2::vector                    -- pgvector index: the 50 nearest
   LIMIT 50)
SELECT id, kind, text, created_at,
       (1 - distance) * power(0.5, extract(epoch FROM $3::timestamptz - created_at) / 86400 / $4::float8) AS score
  FROM nearest                                          -- meaning, halved every $4 days
 ORDER BY score DESC
 LIMIT $5`;

export const FORGET_SQL = `
WITH gone AS (
  DELETE FROM memories WHERE user_id = $1 RETURNING id) -- rows and their embeddings
INSERT INTO forget_log (tenant_id, user_hash, deleted_rows, at)
SELECT current_setting('app.tenant_id'), $2, count(*), $3 FROM gone
RETURNING deleted_rows`;

// Every call is one transaction with app.tenant_id set: the RLS policy in schema.sql does the scoping,
// so a query that forgets its WHERE clause still can't read another tenant.
export function pgStore(connectionString = process.env.MEMORY_DATABASE_URL): MemoryStore & { pool: pg.Pool } {
  if (!connectionString) throw new Error('Missing MEMORY_DATABASE_URL in .env');
  const pool = new pg.Pool({ connectionString });

  const tenantDb = (c: pg.PoolClient): TenantDb => ({
    async current(userId, kind, key) {
      const { rows } = await c.query(
        `SELECT * FROM memories WHERE user_id IS NOT DISTINCT FROM $1 AND kind = $2 AND key = $3 AND superseded_by IS NULL
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [userId, kind, key],
      );
      return rows[0] ? toMemory(rows[0]) : undefined;
    },
    async insert(m) {
      await c.query(`INSERT INTO memory_tenants (tenant_id) VALUES (current_setting('app.tenant_id')) ON CONFLICT DO NOTHING`);
      const { rows } = await c.query(
        `INSERT INTO memories (id, tenant_id, user_id, kind, key, text, embedding, created_at, expires_at)
         VALUES ($1, current_setting('app.tenant_id'), $2, $3, $4, $5, $6::vector, $7, $8) RETURNING *`,
        [m.id, m.userId, m.kind, m.key, m.text, JSON.stringify(m.embedding), m.createdAt, m.expiresAt],
      );
      return toMemory(rows[0]);
    },
    async supersede(oldId, newId, at) {
      await c.query(`UPDATE memories SET superseded_by = $2, superseded_at = $3 WHERE id = $1`, [oldId, newId, at]);
    },
    async recall(userId, embedding, now, halfLifeDays, limit) {
      await c.query(`SET LOCAL hnsw.iterative_scan = relaxed_order`); // pgvector 0.8+: filters don't starve the index
      const { rows } = await c.query(RECALL_SQL, [userId, JSON.stringify(embedding), now, halfLifeDays, limit]);
      return rows.map((r) => ({ id: r.id, kind: r.kind, text: r.text, createdAt: r.created_at, score: Number(r.score) }));
    },
    async forgetUser(userId, at) {
      const { rows } = await c.query(FORGET_SQL, [userId, hashUser(userId), at]);
      return Number(rows[0].deleted_rows);
    },
    async sweep(now, historyDays) {
      const expired = await c.query(`DELETE FROM memories WHERE expires_at <= $1`, [now]);
      const superseded = await c.query(`DELETE FROM memories WHERE superseded_at < $1::timestamptz - make_interval(days => $2)`, [
        now,
        historyDays,
      ]);
      return { expired: expired.rowCount ?? 0, superseded: superseded.rowCount ?? 0 };
    },
  });

  return {
    pool,
    async asTenant(tenantId, fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]); // true = this transaction only
        const out = await fn(tenantDb(c));
        await c.query('COMMIT');
        return out;
      } catch (err) {
        await c.query('ROLLBACK');
        throw err;
      } finally {
        c.release();
      }
    },
    async tenants() {
      const { rows } = await pool.query(`SELECT tenant_id FROM memory_tenants ORDER BY tenant_id`);
      return rows.map((r) => r.tenant_id);
    },
  };
}

// For the tests and the demo: same contract, kept in an array. asTenant only ever hands out
// that tenant's rows, the way row-level security does in Postgres.
export function memoryStore() {
  const rows: Memory[] = [];
  const forgetLog: { tenantId: string; userHash: string; deletedRows: number; at: Date }[] = [];
  const remove = (pred: (m: Memory) => boolean) => {
    let n = 0;
    for (let i = rows.length - 1; i >= 0; i--) if (pred(rows[i])) (rows.splice(i, 1), n++);
    return n;
  };

  const tenantDb = (tenantId: string): TenantDb => {
    const mine = () => rows.filter((m) => m.tenantId === tenantId);
    return {
      current: async (userId, kind, key) =>
        mine()
          .filter((m) => m.userId === userId && m.kind === kind && m.key === key && !m.supersededBy)
          .at(-1),
      insert: async (m) => {
        const row: Memory = { ...m, tenantId, supersededBy: null, supersededAt: null };
        rows.push(row);
        return row;
      },
      supersede: async (oldId, newId, at) => {
        const old = mine().find((m) => m.id === oldId);
        if (old) Object.assign(old, { supersededBy: newId, supersededAt: at });
      },
      recall: async (userId, embedding, now, halfLifeDays, limit): Promise<Recalled[]> =>
        mine()
          .filter((m) => (m.userId === userId || m.userId === null) && !m.supersededBy && (!m.expiresAt || m.expiresAt > now))
          .map((m) => ({ m, similarity: cosine(m.embedding, embedding) }))
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, 50)
          .map(({ m, similarity }) => ({ id: m.id, kind: m.kind, text: m.text, createdAt: m.createdAt, score: score(similarity, m.createdAt, now, halfLifeDays) }))
          .sort((a, b) => b.score - a.score)
          .slice(0, limit),
      forgetUser: async (userId, at) => {
        const n = remove((m) => m.tenantId === tenantId && m.userId === userId);
        forgetLog.push({ tenantId, userHash: hashUser(userId), deletedRows: n, at });
        return n;
      },
      sweep: async (now, historyDays) => ({
        expired: remove((m) => m.tenantId === tenantId && !!m.expiresAt && m.expiresAt <= now),
        superseded: remove((m) => m.tenantId === tenantId && !!m.supersededAt && m.supersededAt.getTime() < now.getTime() - historyDays * DAY),
      }),
    };
  };

  const store: MemoryStore = {
    asTenant: async (tenantId, fn) => fn(tenantDb(tenantId)),
    tenants: async () => [...new Set(rows.map((m) => m.tenantId))].sort(),
  };
  return { store, rows, forgetLog };
}

// The anti-pattern from the video: one table, nearest vectors, no owner. Only here to show the leak.
export function naiveSearch(rows: Memory[], embedding: number[], limit = 5) {
  return rows
    .map((m) => ({ text: m.text, tenantId: m.tenantId, userId: m.userId, similarity: cosine(m.embedding, embedding) }))
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}
