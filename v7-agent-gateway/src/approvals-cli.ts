import { createGateway } from './gateway.js';
import { pgStore } from './store.js';
import { demoWorld } from './tools.js';

// npm run approvals                     list what is waiting, with the exact change
// npm run approvals -- approve <id>     run it, if it would still make the same change
// npm run approvals -- reject <id>
const [command, id] = process.argv.slice(2);
const who = process.env.USER ?? 'unknown';

const { databases, tools } = demoWorld();
const store = pgStore();
const gateway = createGateway(tools, store);

if (!command) {
  const pending = await store.listPending();
  if (!pending.length) console.log('Nothing waiting.');
  for (const a of pending) {
    console.log(`${a.id}  ${a.target.env} ${a.target.resource}  until ${a.expiresAt.toISOString()}`);
    console.log(`  agent's reason: ${a.call.reason ?? '(none)'}`);
    console.log(`  change: ${a.preview.summary}\n`);
  }
} else if (command === 'approve' && id) {
  console.log(await gateway.executeApproved(id, who));
} else if (command === 'reject' && id) {
  await gateway.reject(id, who);
  console.log(`rejected ${id}`);
} else {
  console.log('usage: npm run approvals [-- approve <id> | -- reject <id>]');
}

await store.pool.end();
for (const db of databases.values()) await db.pool.end();
