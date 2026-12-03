import { httpEmbed } from './embed.js';
import { createMemory } from './memory.js';
import { pgStore } from './store.js';

// Run it every night (cron, a scheduled job): expired memories and old history are deleted, tenant by tenant
const store = pgStore();
const memory = createMemory({ store, embed: httpEmbed(), historyDays: Number(process.env.HISTORY_DAYS ?? 30) });
const { expired, superseded } = await memory.sweep();
console.log(`deleted ${expired} expired and ${superseded} superseded memories`);
await store.pool.end();
