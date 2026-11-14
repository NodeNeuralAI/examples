// The requests from the video, replayed through the proxy with an in-memory store, a fake provider
// and a fake clock (no database, no provider key, no cost).
import { hashKey } from './keys.js';
import { createProxy } from './proxy.js';
import { rateLimiter } from './rate.js';
import { memoryStore } from './store.js';
import type { AppKey } from './types.js';
import { fakeUpstream } from './upstream.js';

const SECRET = 'nn_live_demo_support_bot';
const key: AppKey = {
  id: 'key_support',
  app: 'support-bot',
  hash: hashKey(SECRET),
  models: ['small-model'],
  maxOutputTokens: 1024,
  ratePerMinute: 60,
  dailyBudgetUsd: 50,
  hourlyAlertUsd: 5,
  status: 'active',
};

let clock = Date.parse('2026-02-11T03:00:00Z');
const now = () => new Date(clock);
const { store, spend } = memoryStore([key]);
const upstream = fakeUpstream();
const alerts: string[] = [];
const proxy = createProxy({ store, upstream, rate: rateLimiter(() => clock), alert: (m) => void alerts.push(m), now });

const ask = (model: string, content: string, max_tokens?: number) =>
  proxy.handle(SECRET, { model, messages: [{ role: 'user', content }], max_tokens });
const show = (label: string, r: { status: number; body: any }) =>
  console.log(`${label.padEnd(46)} → ${r.status} ${r.body?.error?.message ?? 'forwarded'}`);

console.log('Quiz');
show('1. support-bot · small-model · normal question', await ask('small-model', 'Where is my order 471?'));
show('2. support-bot · large-model', await ask('large-model', 'Where is my order 471?'));
show('3. support-bot · max_tokens 64,000', await ask('small-model', 'Write everything you know.', 64_000));
console.log(`   provider saw max_tokens = ${upstream.calls.at(-1)?.max_tokens}`);
clock += 60_000;
let burst = { ok: 0, limited: 0 };
for (let i = 0; i < 400; i++) (await ask('small-model', 'hi')).status === 200 ? burst.ok++ : burst.limited++;
console.log(`4. same key · 400 requests in one minute         → ${burst.ok} forwarded, ${burst.limited} × 429 rate limit`);

console.log('\nThe stolen key, paced under the rate limit with 120k-character prompts');
const huge = 'x'.repeat(120_000);
let minutes = 0;
let last = { status: 200, body: {} as any };
while (last.status === 200 && minutes < 120) {
  clock += 60_000;
  minutes++;
  for (let i = 0; i < 60 && last.status === 200; i++) last = await ask('small-model', huge);
}
show(`after ${minutes} min`, last);
console.log(`   alert: ${alerts[0]}`);
console.log(`   spent today: $${spend(key.id, now()).spent.toFixed(2)} of a $${key.dailyBudgetUsd} budget · provider key never left the proxy`);
