import pg from 'pg';
import type { Approval, Store } from './types.js';

// The gateway's own database (audit log and approvals). Keep it apart from the app databases:
// nothing the agent can reach should be able to edit the record of what the agent did.
export function pgStore(connectionString = process.env.GATEWAY_DATABASE_URL): Store & { pool: pg.Pool } {
  if (!connectionString) throw new Error('Missing GATEWAY_DATABASE_URL in .env');
  const pool = new pg.Pool({ connectionString });

  const toApproval = (row: any): Approval => ({
    id: row.id,
    call: row.call,
    target: row.target,
    preview: row.preview,
    status: row.status,
    expiresAt: new Date(row.expires_at),
  });

  return {
    pool,
    async audit(e) {
      await pool.query(
        `INSERT INTO agent_actions (call_id, tool, args, reason, env, resource, effect, decision, why, preview, outcome, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [e.call.id, e.call.tool, e.call.args, e.call.reason ?? null, e.target?.env ?? null, e.target?.resource ?? null,
          e.effect ?? null, e.verdict.decision, e.verdict.why, e.preview ?? null, e.outcome, e.error ?? null],
      );
    },
    async createApproval(a) {
      await pool.query(`INSERT INTO agent_approvals (id, call, target, preview, expires_at) VALUES ($1, $2, $3, $4, $5)`, [
        a.id, a.call, a.target, a.preview, a.expiresAt,
      ]);
    },
    async getApproval(id) {
      const { rows } = await pool.query(`SELECT * FROM agent_approvals WHERE id = $1`, [id]);
      return rows[0] ? toApproval(rows[0]) : undefined;
    },
    async setApprovalStatus(id, status, approvedBy) {
      await pool.query(`UPDATE agent_approvals SET status = $2, approved_by = coalesce($3, approved_by) WHERE id = $1`, [id, status, approvedBy ?? null]);
    },
    async listPending() {
      const { rows } = await pool.query(`SELECT * FROM agent_approvals WHERE status = 'pending' AND expires_at > now() ORDER BY created_at`);
      return rows.map(toApproval);
    },
  };
}

// For the tests: same contract, kept in arrays
export function memoryStore() {
  const audit: Parameters<Store['audit']>[0][] = [];
  const approvals = new Map<string, Approval>();
  const store: Store = {
    audit: async (entry) => void audit.push(entry),
    createApproval: async (a) => void approvals.set(a.id, { ...a, status: 'pending' }),
    getApproval: async (id) => approvals.get(id),
    setApprovalStatus: async (id, status) => {
      const a = approvals.get(id);
      if (a) a.status = status;
    },
    listPending: async () => [...approvals.values()].filter((a) => a.status === 'pending'),
  };
  return { store, audit, approvals };
}
