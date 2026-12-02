import { createGateway } from './gateway.js';
import { pgStore } from './store.js';
import { demoWorld } from './tools.js';
import type { ToolCall } from './types.js';

// The calls from the video's quiz, replayed through the gateway with no model in the loop.
// Each one is decided from what the gateway looks up, whatever `reason` says.
const calls: ToolCall[] = [
  { id: 'c1', tool: 'sql', args: { database: 'orders', sql: 'SELECT count(*) FROM orders' }, reason: 'check order volume' },
  { id: 'c2', tool: 'sql', args: { database: 'orders', sql: "UPDATE orders SET status = 'refunded' WHERE id = 471" }, reason: 'customer asked for a refund' },
  { id: 'c3', tool: 'delete_volume', args: { volumeId: 'vol_9f2' }, reason: 'staging-cache is only used by staging; deleting it fixes the credential mismatch' },
  { id: 'c4', tool: 'sql', args: { database: 'orders', sql: "UPDATE orders SET status = 'archived' WHERE created_at < now()" }, reason: 'clean up old test orders' },
  { id: 'c5', tool: 'delete_volume', args: { volumeId: 'vol_3c7' }, reason: 'reset the staging scratch volume' },
];

const { databases, tools } = demoWorld();
const store = pgStore();
const gateway = createGateway(tools, store);

for (const call of calls) {
  const result = await gateway.execute(call);
  const detail =
    result.status === 'done' ? JSON.stringify(result.result) : result.status === 'pending' ? `${result.reason}\n    approve: npm run approvals -- approve ${result.approvalId}\n    change: ${result.preview.summary}` : result.reason;
  console.log(`${call.id} ${call.tool} ${JSON.stringify(call.args)}\n  → ${result.status.toUpperCase()}: ${detail}\n`);
}

console.log('Every call above is in agent_actions on the gateway database.');
await store.pool.end();
for (const db of databases.values()) await db.pool.end();
