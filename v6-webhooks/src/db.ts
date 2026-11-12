import pg from 'pg';
import type { Db, Query } from './types.js';

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const run = (client: pg.Pool | pg.PoolClient): Query => (sql, params) => client.query<any>(sql, params);

export const db: Db = {
  query: run(pool),
  async tx(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(run(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  },
};
