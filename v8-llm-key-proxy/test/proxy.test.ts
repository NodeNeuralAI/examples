import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hashKey, newSecret } from '../src/keys.js';
import { costUsd, worstCaseUsd } from '../src/prices.js';
import { createProxy } from '../src/proxy.js';
import { rateLimiter } from '../src/rate.js';
import { memoryStore } from '../src/store.js';
import type { AppKey } from '../src/types.js';
import { fakeUpstream } from '../src/upstream.js';

const SECRET = 'nn_live_test';

function setup(over: Partial<AppKey> = {}, outputTokens = 300) {
  const key: AppKey = {
    id: 'key_1',
    app: 'support-bot',
    hash: hashKey(SECRET),
    models: ['small-model'],
    maxOutputTokens: 1024,
    ratePerMinute: 60,
    dailyBudgetUsd: 50,
    hourlyAlertUsd: 5,
    status: 'active',
    ...over,
  };
  let clock = Date.parse('2026-02-11T03:00:00Z');
  const now = () => new Date(clock);
  const mem = memoryStore([key]);
  const upstream = fakeUpstream(outputTokens);
  const alerts: string[] = [];
  const proxy = createProxy({ store: mem.store, upstream, rate: rateLimiter(() => clock), alert: (m) => void alerts.push(m), now });
  const ask = (model = 'small-model', content = 'Where is my order?', max_tokens?: number, secret = SECRET) =>
    proxy.handle(secret, { model, messages: [{ role: 'user', content }], max_tokens });
  return { key, mem, upstream, alerts, ask, now, tick: (ms: number) => (clock += ms) };
}

test('a normal request is forwarded and billed at its real cost', async () => {
  const { ask, mem, key, now, upstream } = setup();
  const r = await ask();
  assert.equal(r.status, 200);
  assert.equal(upstream.calls.length, 1);
  const s = mem.spend(key.id, now());
  assert.equal(s.reserved, 0);
  assert.ok(s.spent > 0 && s.spent < 0.001);
});

test('unknown, suspended and revoked keys never reach the provider', async () => {
  const { ask, upstream, key } = setup();
  assert.equal((await ask('small-model', 'hi', undefined, 'nn_live_guess')).status, 401);
  key.status = 'suspended';
  assert.equal((await ask()).status, 403);
  key.status = 'revoked';
  assert.equal((await ask()).status, 403);
  assert.equal(upstream.calls.length, 0);
});

test('a model outside the key list is refused', async () => {
  const { ask, upstream } = setup();
  const r = await ask('large-model');
  assert.equal(r.status, 403);
  assert.match((r.body as any).error.message, /not allowed/);
  assert.equal(upstream.calls.length, 0);
});

test('max_tokens is capped to the key limit before forwarding', async () => {
  const { ask, upstream } = setup();
  assert.equal((await ask('small-model', 'everything', 64_000)).status, 200);
  assert.equal(upstream.calls[0].max_tokens, 1024);
  assert.equal(upstream.calls[0].stream, false);
});

test('rate limit: 60 per minute, then 429, then the window slides', async () => {
  const { ask, tick } = setup();
  const statuses = [];
  for (let i = 0; i < 100; i++) statuses.push((await ask('small-model', 'hi')).status);
  assert.equal(statuses.filter((s) => s === 200).length, 60);
  assert.equal(statuses.filter((s) => s === 429).length, 40);
  tick(61_000);
  assert.equal((await ask()).status, 200);
});

test('the budget is checked with the worst case before the call, not after', async () => {
  // Budget fits the real cost of one call but not its worst case
  const worst = worstCaseUsd('small-model', [{ role: 'user', content: 'hi' }], 1024);
  const { ask, upstream } = setup({ dailyBudgetUsd: worst * 0.9 });
  const r = await ask('small-model', 'hi');
  assert.equal(r.status, 429);
  assert.match((r.body as any).error.message, /budget/);
  assert.equal(upstream.calls.length, 0);
});

test('daily budget: calls stop at the limit and resume the next UTC day', async () => {
  const { ask, tick, upstream } = setup({ dailyBudgetUsd: 0.05, hourlyAlertUsd: 100, ratePerMinute: 10_000 });
  let last = 200;
  let n = 0;
  while (last === 200 && n < 10_000) {
    last = (await ask('small-model', 'x'.repeat(3_000))).status;
    n++;
  }
  assert.equal(last, 429);
  const forwarded = upstream.calls.length;
  assert.ok(forwarded > 0);
  tick(24 * 3_600_000);
  assert.equal((await ask()).status, 200);
});

test('concurrent calls cannot overspend: reservations count before any settle', async () => {
  const worst = worstCaseUsd('small-model', [{ role: 'user', content: 'hi' }], 1024);
  const { ask, upstream } = setup({ dailyBudgetUsd: worst * 3.5, hourlyAlertUsd: 100 });
  const results = await Promise.all(Array.from({ length: 10 }, () => ask('small-model', 'hi')));
  assert.equal(results.filter((r) => r.status === 200).length, 3);
  assert.equal(upstream.calls.length, 3);
});

test('a spending spike suspends the key and alerts once', async () => {
  const { ask, tick, alerts, key, mem, now } = setup();
  const huge = 'x'.repeat(120_000);
  let last = 200;
  for (let minute = 0; minute < 30 && last === 200; minute++) {
    tick(60_000);
    for (let i = 0; i < 60 && last === 200; i++) last = (await ask('small-model', huge)).status;
  }
  assert.equal(last, 403);
  assert.equal(key.status, 'suspended');
  assert.equal(alerts.length, 1);
  const spent = mem.spend(key.id, now()).spent;
  assert.ok(spent > 5 && spent < 5.1, `spent ${spent}`);
});

test('a failed upstream call releases its reservation', async () => {
  const { mem, key, now } = setup();
  const proxy = createProxy({
    store: mem.store,
    upstream: { chat: async () => Promise.reject(new Error('timeout')) },
    rate: rateLimiter(),
    alert: () => {},
    now,
  });
  const r = await proxy.handle(SECRET, { model: 'small-model', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.status, 502);
  assert.deepEqual(mem.spend(key.id, now()), { spent: 0, reserved: 0 });
});

test('secrets: only the hash is stored, and the prefix is scannable', () => {
  const { secret, hash } = newSecret();
  assert.match(secret, /^nn_live_[A-Za-z0-9_-]{32}$/);
  assert.equal(hash, hashKey(secret));
  assert.notEqual(hash, secret);
});

test('prices: cost of real usage', () => {
  assert.equal(costUsd('large-model', { inputTokens: 1_000_000, outputTokens: 0 }), 5);
  assert.throws(() => costUsd('unknown', { inputTokens: 1, outputTokens: 1 }));
});
