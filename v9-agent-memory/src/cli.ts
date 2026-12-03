import { httpEmbed } from './embed.js';
import { createMemory } from './memory.js';
import { pgStore } from './store.js';

// npm run memory -- remember <tenant> <user> <kind> <key|-> "<text>"
// npm run memory -- recall <tenant> <user> "<question>"
// npm run memory -- forget <tenant> <user>
const [cmd, tenantId, userId, ...rest] = process.argv.slice(2);
const store = pgStore();
const memory = createMemory({ store, embed: httpEmbed(), halfLifeDays: Number(process.env.RECALL_HALF_LIFE_DAYS ?? 90) });

if (!tenantId || !userId) {
  console.log('commands: remember <tenant> <user> <kind> <key|-> "<text>" · recall <tenant> <user> "<question>" · forget <tenant> <user>');
} else if (cmd === 'remember') {
  const [kind, key, text] = rest;
  console.log(await memory.remember({ tenantId, userId }, { kind, key: key === '-' ? undefined : key, text }));
} else if (cmd === 'recall') {
  console.table(await memory.recall({ tenantId, userId }, rest.join(' ')));
} else if (cmd === 'forget') {
  console.log(`deleted ${await memory.forget({ tenantId, userId })} memories of ${userId} in ${tenantId}`);
}
await store.pool.end();
