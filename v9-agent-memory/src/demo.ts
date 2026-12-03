// The scenes from the video, with an in-memory store, a fake embedding and a fake clock
// (no database, no embeddings provider, no cost).
import { fakeEmbed } from './embed.js';
import { createMemory } from './memory.js';
import { memoryStore, naiveSearch } from './store.js';
import type { Session } from './types.js';

let clock = Date.parse('2026-03-02T09:14:00Z');
const DAY = 86_400_000;
const { store, rows } = memoryStore();
const memory = createMemory({ store, embed: fakeEmbed, now: () => new Date(clock) });

const ana: Session = { tenantId: 'acme', userId: 'ana' };
const ben: Session = { tenantId: 'globex', userId: 'ben' };
const bensQuestion = 'Can you confirm my delivery address?';

await memory.remember(ana, { kind: 'contact', key: 'delivery-address', text: 'New delivery address: 12 Oak St, Springfield' });
for (const text of ['Asked about order 471', 'Order 471 arrived late', 'Asked to change the delivery window'])
  await memory.remember(ana, { kind: 'episode', text });

console.log('1. One table, nearest vectors, no owner (the anti-pattern)');
const leak = naiveSearch(rows, await fakeEmbed(bensQuestion), 1)[0];
console.log(`   globex/ben asks "${bensQuestion}"`);
console.log(`   top hit: "${leak.text}" ← ${leak.tenantId}/${leak.userId}'s memory`);

console.log('\n2. The quiz: what Ana\'s chat wants to remember');
const show = (label: string, r: object) => console.log(`   ${label.padEnd(44)} → ${JSON.stringify(r)}`);
const first = await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers email over phone' });
show('one: prefers email', first);
show('two: card number and CVV', await memory.remember(ana, { kind: 'payment', text: 'Card 4111 1111 1111 1111, cvv 123' }));
show('two, as a "preference"', await memory.remember(ana, { kind: 'preference', text: 'Pays with card 4111 1111 1111 1111' }));
show('three: refund policy (tenant-wide)', await memory.remember(ana, { kind: 'tenant_fact', key: 'refund-window', text: 'Refunds within 30 days' }));
clock += 7 * DAY;
show('four, a week later: "call me, not email"', await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers a phone call, not email' }));

console.log('\n3. The same question through the memory service');
const forBen = await memory.recall(ben, bensQuestion);
console.log(`   globex/ben: ${forBen.length} memories → the agent asks which address to use`);
const contact = await memory.recall(ana, 'How should we contact her? Email or phone call?', 1);
console.log(`   acme/ana, how to contact her → "${contact[0]?.text}"`);
const before = rows.filter((m) => m.tenantId === 'acme' && m.userId === 'ana').length;
const deleted = await memory.forget(ana);
const after = (await memory.recall(ana, 'address order email phone', 50)).filter((m) => m.kind !== 'tenant_fact').length;
console.log(`   acme/ana: "delete my data" → ${deleted} of ${before} memories deleted, embeddings included · ${after} left`);
console.log(`   tenant facts stay: ${rows.filter((m) => m.tenantId === 'acme').map((m) => `"${m.text}"`).join(', ')}`);

console.log('\n4. Expiry');
await memory.remember(ana, { kind: 'episode', text: 'Asked about order 512' });
clock += 31 * DAY;
console.log(`   31 days later, nightly sweep → ${JSON.stringify(await memory.sweep())}`);
