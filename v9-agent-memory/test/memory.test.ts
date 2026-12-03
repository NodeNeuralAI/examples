import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeEmbed } from '../src/embed.js';
import { createMemory, score } from '../src/memory.js';
import { looksSecret } from '../src/policy.js';
import { hashUser, memoryStore, naiveSearch } from '../src/store.js';
import type { Session } from '../src/types.js';

const DAY = 86_400_000;
const ana: Session = { tenantId: 'acme', userId: 'ana' };
const carl: Session = { tenantId: 'acme', userId: 'carl' };
const ben: Session = { tenantId: 'globex', userId: 'ben' };

function setup() {
  let clock = Date.parse('2026-03-02T09:00:00Z');
  const mem = memoryStore();
  const memory = createMemory({ store: mem.store, embed: fakeEmbed, now: () => new Date(clock), halfLifeDays: 90, historyDays: 30 });
  return { ...mem, memory, tick: (ms: number) => (clock += ms) };
}

const stored = (r: object) => {
  assert.ok('stored' in r, JSON.stringify(r));
  return r as { stored: string; replaced?: string };
};

test('the anti-pattern leaks: a nearest-vector search over one table returns another tenant\'s address', async () => {
  const { memory, rows } = setup();
  stored(await memory.remember(ana, { kind: 'contact', key: 'delivery-address', text: 'New delivery address: 12 Oak St, Springfield' }));
  const top = naiveSearch(rows, await fakeEmbed('Can you confirm my delivery address?'), 1)[0];
  assert.equal(top.tenantId, 'acme');
  assert.match(top.text, /12 Oak St/);
});

test('recall is scoped: another tenant sees nothing, another user of the same tenant sees only tenant facts', async () => {
  const { memory } = setup();
  stored(await memory.remember(ana, { kind: 'contact', key: 'delivery-address', text: 'New delivery address: 12 Oak St, Springfield' }));
  stored(await memory.remember(ana, { kind: 'tenant_fact', key: 'refund-window', text: 'Refunds within 30 days for delivery problems' }));

  assert.deepEqual(await memory.recall(ben, 'Can you confirm my delivery address? Refunds?'), []);

  const forCarl = await memory.recall(carl, 'Can you confirm my delivery address? Refunds?');
  assert.deepEqual(forCarl.map((m) => m.kind), ['tenant_fact']);

  const forAna = await memory.recall(ana, 'Can you confirm my delivery address?');
  assert.match(forAna[0].text, /12 Oak St/);
});

test('write policy: unknown kinds are refused and nothing is stored', async () => {
  const { memory, rows } = setup();
  const r = await memory.remember(ana, { kind: 'payment', text: 'Card 4111 1111 1111 1111, cvv 123' });
  assert.deepEqual(r, { refused: 'kind payment is not allowed' });
  assert.equal(rows.length, 0);
});

test('write policy: secrets are refused even inside an allowed kind', async () => {
  const { memory, rows } = setup();
  for (const text of ['Pays with card 4111 1111 1111 1111', 'Her password: hunter2', 'Uses key sk-abcdefghijklmnopqrstuv']) {
    assert.deepEqual(await memory.remember(ana, { kind: 'preference', text }), { refused: 'secrets are never memories' }, text);
  }
  assert.equal(rows.length, 0);
});

test('the secret check leaves ordinary numbers alone', () => {
  assert.equal(looksSecret('Asked about order 4711234'), false);
  assert.equal(looksSecret('Call +1 555 0100 after 6pm'), false);
  assert.equal(looksSecret('Tracking 1234 5678 9012 3456'), false); // 16 digits, fails Luhn
  assert.equal(looksSecret('card 4111-1111-1111-1111'), true);
});

test('same subject, new fact: the new memory supersedes the old one and recall returns only the new one', async () => {
  const { memory, rows, tick } = setup();
  const first = stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers email over phone' }));
  tick(7 * DAY);
  const second = stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers a phone call, not email' }));
  assert.equal(second.replaced, first.stored);

  const hits = await memory.recall(ana, 'email or phone call?', 5);
  assert.deepEqual(hits.map((h) => h.text), ['Prefers a phone call, not email']);
  const old = rows.find((m) => m.id === first.stored)!;
  assert.equal(old.supersededBy, second.stored); // kept as history until the sweep
});

test('supersede never crosses users: Carl\'s preference does not replace Ana\'s', async () => {
  const { memory } = setup();
  stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers email' }));
  const r = stored(await memory.remember(carl, { kind: 'preference', key: 'contact-channel', text: 'Prefers phone' }));
  assert.equal(r.replaced, undefined);
  assert.equal((await memory.recall(ana, 'prefers email phone')).length, 1);
});

test('expired memories are never recalled, and the sweep deletes them and old history', async () => {
  const { memory, rows, tick } = setup();
  stored(await memory.remember(ana, { kind: 'episode', text: 'Asked about order 471' })); // 30 days
  stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers email' }));
  stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers phone' }));
  tick(31 * DAY);

  assert.deepEqual((await memory.recall(ana, 'order 471')).map((m) => m.text), ['Prefers phone']); // the episode expired: gone before any sweep
  assert.deepEqual(await memory.sweep(), { expired: 1, superseded: 1 });
  assert.deepEqual(rows.map((m) => m.text), ['Prefers phone']);
});

test('recall ranks by meaning and age: a score halves every half-life', async () => {
  const now = new Date('2026-06-01T00:00:00Z');
  assert.equal(score(0.8, now, now, 90), 0.8);
  assert.ok(Math.abs(score(0.8, new Date(now.getTime() - 90 * DAY), now, 90) - 0.4) < 1e-9);

  const { memory, tick } = setup();
  stored(await memory.remember(ana, { kind: 'contact', key: 'phone', text: 'Phone number ends 0100' }));
  tick(120 * DAY);
  stored(await memory.remember(ana, { kind: 'contact', key: 'phone-work', text: 'Work phone number ends 0199' }));
  const hits = await memory.recall(ana, 'phone number', 2);
  assert.match(hits[0].text, /Work phone/); // slightly less similar, much newer
});

test('forget deletes every memory of the user, in that tenant only, and logs a hash, not the id', async () => {
  const { memory, rows, forgetLog } = setup();
  const anaAtGlobex: Session = { tenantId: 'globex', userId: 'ana' };
  stored(await memory.remember(ana, { kind: 'contact', key: 'delivery-address', text: '12 Oak St' }));
  stored(await memory.remember(ana, { kind: 'episode', text: 'Asked about order 471' }));
  stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers email' }));
  stored(await memory.remember(ana, { kind: 'preference', key: 'contact-channel', text: 'Prefers phone' })); // + superseded row
  stored(await memory.remember(ana, { kind: 'tenant_fact', key: 'refund-window', text: 'Refunds within 30 days' }));
  stored(await memory.remember(anaAtGlobex, { kind: 'episode', text: 'Another company, same user id' }));

  assert.equal(await memory.forget(ana), 4);
  assert.equal(rows.filter((m) => m.tenantId === 'acme' && m.userId === 'ana').length, 0);
  assert.equal(rows.filter((m) => m.tenantId === 'acme' && m.userId === null).length, 1); // tenant facts stay
  assert.equal(rows.filter((m) => m.tenantId === 'globex').length, 1);
  assert.deepEqual(forgetLog.map((l) => [l.tenantId, l.userHash, l.deletedRows]), [['acme', hashUser('ana'), 4]]);
  assert.notEqual(forgetLog[0].userHash, 'ana');
});
