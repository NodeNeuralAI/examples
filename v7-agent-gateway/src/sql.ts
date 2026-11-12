import pg from 'pg';
import type { Credential, Effect, Env, Tool } from './types.js';

// The databases an agent may name. The environment comes from this registry, so calling a production
// database "staging" changes nothing. Read from DATABASES in .env: name=env=url, comma-separated.
export type Database = { name: string; env: Env; pool: pg.Pool };

export function databasesFromEnv(value = process.env.DATABASES ?? ''): Map<string, Database> {
  const entries = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      const [name, env, ...url] = item.split('=');
      if (env !== 'production' && env !== 'staging') throw new Error(`DATABASES: ${name} needs env production or staging`);
      return [name, { name, env, pool: new pg.Pool({ connectionString: url.join('=') }) }] as const;
    });
  return new Map(entries);
}

// The first keyword decides the effect. The database role decides what actually runs (schema.sql),
// so a statement that slips past this check still fails on permissions.
const DESTRUCTIVE = /^(delete|drop|truncate|alter|grant|revoke|create|comment|reindex|vacuum|cluster)\b/i;
const WRITE = /^(insert|update|merge|copy)\b/i;

export function sqlEffect(sql: string): Effect {
  const statement = sql.trim().replace(/;\s*$/, '');
  if (statement.includes(';')) return 'destructive'; // several statements: refuse to guess
  if (DESTRUCTIVE.test(statement)) return 'destructive';
  if (WRITE.test(statement)) return 'write';
  return 'read';
}

const str = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`);
  return value;
};

// Runs one statement inside a transaction under the role the credential grants, with a short timeout.
// `commit: false` is the dry run: same statement, same role, then ROLLBACK.
async function inRole(db: Database, credential: Credential, sql: string, commit: boolean) {
  if (credential.env !== db.env) throw new Error(`credential for ${credential.env}, database is ${db.env}`);
  if (credential.expiresAt.getTime() <= Date.now()) throw new Error('credential expired');
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL ROLE ${credential.role}`);
    await client.query(`SET LOCAL statement_timeout = '5s'`);
    const result = await client.query(sql);
    await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export function sqlTools(databases: Map<string, Database>): Tool[] {
  const database = (args: Record<string, unknown>) => {
    const name = str(args.database, 'database');
    const db = databases.get(name);
    if (!db) throw new Error(`unknown database ${name}`);
    return db;
  };
  const target = async (args: Record<string, unknown>) => {
    const db = database(args);
    return { env: db.env, resource: `db:${db.name}` };
  };
  const inputSchema = {
    type: 'object',
    properties: {
      database: { type: 'string', enum: [...databases.keys()] },
      sql: { type: 'string', description: 'One SQL statement' },
    },
    required: ['database', 'sql'],
  };

  return [
    {
      name: 'sql',
      description: 'Run one SQL statement. Reads run at once; writes may wait for a person; deletes and DDL in production are refused.',
      inputSchema,
      effect: (args) => sqlEffect(str(args.sql, 'sql')),
      target,
      // The rows the statement would touch, measured by running it and rolling back
      async preview(args, tgt) {
        const sql = str(args.sql, 'sql');
        const effect = sqlEffect(sql);
        const dryRunRole = effect === 'destructive' ? 'agent_admin' : 'agent_write';
        const credential: Credential = { env: tgt.env, scope: 'preview', role: dryRunRole, expiresAt: new Date(Date.now() + 60_000) };
        try {
          const result = await inRole(database(args), credential, sql, false);
          return { summary: `${sql.trim()} → ${result.rowCount ?? 0} row(s)`, rows: result.rowCount ?? 0 };
        } catch (err) {
          // A statement the role can't even dry-run is still shown to the policy, with no row count
          return { summary: `${sql.trim()} → dry run failed: ${(err as Error).message}` };
        }
      },
      async run(args, credential) {
        const result = await inRole(database(args), credential, str(args.sql, 'sql'), true);
        return { rowCount: result.rowCount, rows: result.rows.slice(0, 50) };
      },
    },
  ];
}
