import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { AppKey, KeyStatus, LogEntry, Reservation, Store } from './types.js';

const day = (d: Date) => d.toISOString().slice(0, 10); // budgets reset at 00:00 UTC

const toKey = (r: any): AppKey => ({
  id: r.id,
  app: r.app,
  hash: r.hash,
  models: r.models,
  maxOutputTokens: r.max_output_tokens,
  ratePerMinute: r.rate_per_minute,
  dailyBudgetUsd: Number(r.daily_budget_usd),
  hourlyAlertUsd: Number(r.hourly_alert_usd),
  status: r.status,
});

// Shared by every proxy instance: the budget check is one UPDATE, so two instances can't both spend the last dollar
export function pgStore(connectionString = process.env.PROXY_DATABASE_URL): Store & { pool: pg.Pool } {
  if (!connectionString) throw new Error('Missing PROXY_DATABASE_URL in .env');
  const pool = new pg.Pool({ connectionString });
  return {
    pool,
    async findKey(hash) {
      const { rows } = await pool.query(`SELECT * FROM app_keys WHERE hash = $1`, [hash]);
      return rows[0] ? toKey(rows[0]) : undefined;
    },
    async setStatus(keyId, status) {
      await pool.query(`UPDATE app_keys SET status = $2 WHERE id = $1`, [keyId, status]);
    },
    async reserve(key, usd, now) {
      await pool.query(`INSERT INTO key_spend (key_id, day) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [key.id, day(now)]);
      const { rowCount } = await pool.query(
        `UPDATE key_spend SET reserved_usd = reserved_usd + $3
          WHERE key_id = $1 AND day = $2 AND spent_usd + reserved_usd + $3 <= $4`,
        [key.id, day(now), usd, key.dailyBudgetUsd],
      );
      return rowCount ? { id: randomUUID(), keyId: key.id, day: day(now), usd } : undefined;
    },
    async settle(r, actualUsd, now) {
      await pool.query(
        `UPDATE key_spend SET reserved_usd = reserved_usd - $3, spent_usd = spent_usd + $4 WHERE key_id = $1 AND day = $2`,
        [r.keyId, r.day, r.usd, actualUsd],
      );
      if (actualUsd > 0) await pool.query(`INSERT INTO key_charges (key_id, usd, at) VALUES ($1, $2, $3)`, [r.keyId, actualUsd, now]);
    },
    async spentSince(keyId, since) {
      const { rows } = await pool.query(`SELECT coalesce(sum(usd), 0) AS usd FROM key_charges WHERE key_id = $1 AND at > $2`, [keyId, since]);
      return Number(rows[0].usd);
    },
    async log(e) {
      await pool.query(
        `INSERT INTO proxy_requests (key_id, model, status, reason, reserved_usd, cost_usd, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [e.keyId ?? null, e.model ?? null, e.status, e.reason, e.reservedUsd ?? null, e.costUsd ?? null, e.at],
      );
    },
  };
}

// For the tests and the demo: same contract, kept in maps
export function memoryStore(keys: AppKey[] = []) {
  const byHash = new Map(keys.map((k) => [k.hash, k]));
  const spend = new Map<string, { spent: number; reserved: number }>();
  const charges: { keyId: string; usd: number; at: Date }[] = [];
  const requests: LogEntry[] = [];
  const bucket = (keyId: string, d: string) => {
    const id = `${keyId}:${d}`;
    if (!spend.has(id)) spend.set(id, { spent: 0, reserved: 0 });
    return spend.get(id)!;
  };
  const store: Store = {
    findKey: async (hash) => byHash.get(hash),
    setStatus: async (keyId, status: KeyStatus) => {
      for (const k of byHash.values()) if (k.id === keyId) k.status = status;
    },
    reserve: async (key, usd, now): Promise<Reservation | undefined> => {
      const b = bucket(key.id, day(now));
      if (b.spent + b.reserved + usd > key.dailyBudgetUsd) return undefined;
      b.reserved += usd;
      return { id: randomUUID(), keyId: key.id, day: day(now), usd };
    },
    settle: async (r, actualUsd, now) => {
      const b = bucket(r.keyId, r.day);
      b.reserved -= r.usd;
      b.spent += actualUsd;
      if (actualUsd > 0) charges.push({ keyId: r.keyId, usd: actualUsd, at: now });
    },
    spentSince: async (keyId, since) => charges.filter((c) => c.keyId === keyId && c.at > since).reduce((s, c) => s + c.usd, 0),
    log: async (e) => void requests.push(e),
  };
  return { store, requests, spend: (keyId: string, d: Date) => ({ ...bucket(keyId, day(d)) }) };
}
