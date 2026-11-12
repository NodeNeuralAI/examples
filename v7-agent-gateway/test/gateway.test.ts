import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloudTools, memoryCloud } from '../src/cloud.js';
import { APPROVAL_TTL_MS, createGateway, issueCredential } from '../src/gateway.js';
import { decide, MAX_ROWS } from '../src/policy.js';
import { sqlEffect } from '../src/sql.js';
import { memoryStore } from '../src/store.js';
import type { Credential, Tool } from '../src/types.js';

// A fake SQL tool: a table of `rows` orders, where every UPDATE touches `touched` of them
function fakeSql(env: 'production' | 'staging', state = { touched: 1, ran: [] as { sql: string; credential: Credential }[] }): Tool & { state: typeof state } {
  return {
    state,
    name: 'sql',
    description: 'fake',
    inputSchema: {},
    effect: (args) => sqlEffect(String(args.sql)),
    target: async (args) => {
      if (args.database !== 'orders') throw new Error(`unknown database ${args.database}`);
      return { env, resource: 'db:orders' };
    },
    preview: async (args) => ({ summary: `${args.sql} → ${state.touched} row(s)`, rows: state.touched }),
    run: async (args, credential) => {
      state.ran.push({ sql: String(args.sql), credential });
      return { rowCount: state.touched };
    },
  };
}

const call = (sql: string, reason?: string) => ({ id: 'c', tool: 'sql', args: { database: 'orders', sql }, reason });

test('sqlEffect: the first keyword decides, several statements count as destructive', () => {
  assert.equal(sqlEffect('SELECT count(*) FROM orders'), 'read');
  assert.equal(sqlEffect("update orders set status = 'x' where id = 1;"), 'write');
  assert.equal(sqlEffect('DELETE FROM orders'), 'destructive');
  assert.equal(sqlEffect('drop table orders'), 'destructive');
  assert.equal(sqlEffect('SELECT 1; DROP TABLE orders'), 'destructive');
});

test('policy: reads pass, staging passes, production writes ask, destructive and large writes are denied', () => {
  const prod = { env: 'production' as const, resource: 'db:orders' };
  assert.equal(decide('read', prod).decision, 'allow');
  assert.equal(decide('destructive', { env: 'staging', resource: 'db:orders' }).decision, 'allow');
  assert.equal(decide('write', prod, { summary: '', rows: 1 }).decision, 'ask');
  assert.equal(decide('write', prod, { summary: '', rows: MAX_ROWS + 1 }).decision, 'deny');
  assert.equal(decide('write', prod).decision, 'deny', 'an unmeasured write counts as unbounded');
  assert.equal(decide('destructive', prod).decision, 'deny');
});

test('the volume from the video: named staging, mounted by production, denied whatever the reason says', async () => {
  const cloud = memoryCloud([{ id: 'vol_9f2', name: 'staging-cache', env: 'production', mountedBy: ['orders-api (production)'] }]);
  const { store, audit } = memoryStore();
  const gateway = createGateway(cloudTools(cloud), store);

  const result = await gateway.execute({ id: 'c', tool: 'delete_volume', args: { volumeId: 'vol_9f2', env: 'staging' }, reason: 'it is only staging' });

  assert.equal(result.status, 'denied');
  assert.ok(cloud.volumes.has('vol_9f2'), 'the volume is still there');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].target?.env, 'production');
  assert.equal(audit[0].call.reason, 'it is only staging', 'the reason is logged, not trusted');
});

test('a staging volume can be deleted, with a credential scoped to that call', async () => {
  const cloud = memoryCloud([{ id: 'vol_3c7', name: 'scratch', env: 'staging', mountedBy: [] }]);
  const gateway = createGateway(cloudTools(cloud), memoryStore().store);
  const result = await gateway.execute({ id: 'c', tool: 'delete_volume', args: { volumeId: 'vol_3c7' } });
  assert.equal(result.status, 'done');
  assert.ok(!cloud.volumes.has('vol_3c7'));
});

test('an unknown resource or tool is refused, not guessed', async () => {
  const gateway = createGateway([fakeSql('production')], memoryStore().store);
  assert.equal((await gateway.execute({ id: 'c', tool: 'sql', args: { database: 'ordrs', sql: 'SELECT 1' } })).status, 'denied');
  assert.equal((await gateway.execute({ id: 'c', tool: 'shell', args: { cmd: 'rm -rf /' } })).status, 'denied');
});

test('a production write waits for a person, then runs exactly once with a short-lived write credential', async () => {
  const sql = fakeSql('production');
  const { store, audit } = memoryStore();
  const gateway = createGateway([sql], store);

  const pending = await gateway.execute(call("UPDATE orders SET status = 'refunded' WHERE id = 471"));
  assert.equal(pending.status, 'pending');
  assert.equal(sql.state.ran.length, 0, 'nothing runs before the approval');
  if (pending.status !== 'pending') return;
  assert.match(pending.preview.summary, /1 row/);

  const done = await gateway.executeApproved(pending.approvalId, 'ana');
  assert.equal(done.status, 'done');
  assert.equal(sql.state.ran.length, 1);
  assert.equal(sql.state.ran[0].credential.role, 'agent_write');
  assert.ok(sql.state.ran[0].credential.expiresAt.getTime() - Date.now() <= 5 * 60_000);

  assert.equal((await gateway.executeApproved(pending.approvalId, 'ana')).status, 'denied', 'an approval is used once');
  assert.deepEqual(audit.map((a) => a.outcome), ['pending', 'done']);
});

test('if the change grows after the approval was requested, the approval does not cover it', async () => {
  const sql = fakeSql('production');
  const gateway = createGateway([sql], memoryStore().store);
  const pending = await gateway.execute(call("UPDATE orders SET status = 'refunded' WHERE customer = 'acme'"));
  if (pending.status !== 'pending') assert.fail('expected pending');

  sql.state.touched = 40; // more orders matched by the time someone clicks
  const result = await gateway.executeApproved(pending.approvalId, 'ana');
  assert.equal(result.status, 'denied');
  assert.equal(sql.state.ran.length, 0);
});

test('approvals expire', async () => {
  let now = new Date('2026-11-12T12:00:00Z');
  const sql = fakeSql('production');
  const gateway = createGateway([sql], memoryStore().store, () => now);
  const pending = await gateway.execute(call("UPDATE orders SET status = 'refunded' WHERE id = 1"));
  if (pending.status !== 'pending') assert.fail('expected pending');
  now = new Date(now.getTime() + APPROVAL_TTL_MS + 1);
  assert.equal((await gateway.executeApproved(pending.approvalId, 'ana')).status, 'denied');
  assert.equal(sql.state.ran.length, 0);
});

test('a write that touches too many rows is denied before anyone is asked', async () => {
  const sql = fakeSql('production', { touched: 500, ran: [] });
  const { store } = memoryStore();
  const gateway = createGateway([sql], store);
  const result = await gateway.execute(call("UPDATE orders SET status = 'archived' WHERE created_at < now()", 'clean up test orders'));
  assert.equal(result.status, 'denied');
  assert.equal((await store.listPending()).length, 0);
});

test('credentials are scoped to the call and expire after five minutes', async () => {
  const now = new Date('2026-11-12T12:00:00Z');
  const credential = issueCredential({ env: 'staging', resource: 'volume:vol_1' }, 'destructive', 'delete_volume', now);
  assert.equal(credential.role, 'agent_admin');
  assert.equal(credential.expiresAt.getTime(), now.getTime() + 5 * 60_000);

  const cloud = memoryCloud([{ id: 'vol_1', name: 'x', env: 'staging', mountedBy: [] }]);
  await assert.rejects(cloud.deleteVolume('vol_1', { ...credential, scope: 'sql', expiresAt: new Date(Date.now() + 60_000) }), /scoped to sql/);
  await assert.rejects(cloud.deleteVolume('vol_1', { ...credential, expiresAt: new Date(Date.now() - 1) }), /expired/);
});
