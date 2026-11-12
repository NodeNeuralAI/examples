import { readFileSync } from 'node:fs';
import { databasesFromEnv } from './sql.js';
import { pgStore } from './store.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

for (const db of databasesFromEnv().values()) {
  await db.pool.query(schema);
  // Only staging lets the admin role delete. In production no role the agent can get has DELETE,
  // so even a policy bug ends in "permission denied".
  if (db.env === 'staging') await db.pool.query('GRANT DELETE, TRUNCATE ON orders TO agent_admin');
  else await db.pool.query('REVOKE DELETE, TRUNCATE ON orders FROM agent_admin');
  await db.pool.query(`INSERT INTO orders (id, customer, total) SELECT g, 'customer-' || g, 50 + g FROM generate_series(1, 500) g ON CONFLICT DO NOTHING`);
  console.log(`${db.name} (${db.env}): schema, roles and 500 sample orders`);
  await db.pool.end();
}

const store = pgStore();
await store.pool.query(schema);
console.log('gateway: agent_actions, agent_approvals');
await store.pool.end();
