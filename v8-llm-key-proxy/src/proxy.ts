import { hashKey } from './keys.js';
import { costUsd, worstCaseUsd } from './prices.js';
import type { RateLimiter } from './rate.js';
import type { AppKey, ChatRequest, Store, Upstream } from './types.js';

export type Reply = { status: number; body: unknown };
export type Deps = {
  store: Store;
  upstream: Upstream;
  rate: RateLimiter;
  alert: (message: string) => Promise<void> | void;
  now?: () => Date;
};

export function createProxy({ store, upstream, rate, alert, now = () => new Date() }: Deps) {
  const refuse = async (status: number, reason: string, key?: AppKey, model?: string): Promise<Reply> => {
    await store.log({ keyId: key?.id, model, status, reason, at: now() });
    return { status, body: { error: { message: reason } } };
  };

  async function handle(bearer: string | undefined, req: ChatRequest): Promise<Reply> {
    const key = bearer ? await store.findKey(hashKey(bearer)) : undefined;
    if (!key) return refuse(401, 'unknown key');
    if (key.status !== 'active') return refuse(403, `key ${key.status}`, key);
    if (!key.models.includes(req.model)) return refuse(403, `${req.model} is not allowed for ${key.app}`, key, req.model);
    if (!Array.isArray(req.messages) || req.messages.length === 0) return refuse(400, 'messages required', key, req.model);
    if (!rate.take(key.id, key.ratePerMinute)) return refuse(429, 'rate limit', key, req.model);

    const maxTokens = Math.min(req.max_tokens ?? key.maxOutputTokens, key.maxOutputTokens);
    const worst = worstCaseUsd(req.model, req.messages, maxTokens); // the most this call can cost
    const reservation = await store.reserve(key, worst, now()); // held before the provider sees it
    if (!reservation) return refuse(429, 'daily budget reached', key, req.model);

    let cost = 0;
    try {
      const out = await upstream.chat({ ...req, max_tokens: maxTokens, stream: false });
      cost = costUsd(req.model, out.usage);
      await store.log({ keyId: key.id, model: req.model, status: 200, reason: 'ok', reservedUsd: worst, costUsd: cost, at: now() });
      return { status: 200, body: out.body };
    } catch (err) {
      return refuse(502, `upstream: ${(err as Error).message}`, key, req.model);
    } finally {
      await store.settle(reservation, cost, now()); // swap the worst case for the real cost
      await watch(key);
    }
  }

  // A stolen key spends fast. Compare the last hour with what this app normally spends, and stop it.
  async function watch(key: AppKey) {
    if (key.status !== 'active') return;
    const lastHour = await store.spentSince(key.id, new Date(now().getTime() - 3_600_000));
    if (lastHour <= key.hourlyAlertUsd) return;
    await store.setStatus(key.id, 'suspended');
    key.status = 'suspended';
    await alert(`${key.app}: $${lastHour.toFixed(2)} in the last hour (limit $${key.hourlyAlertUsd.toFixed(2)}). Key suspended.`);
  }

  return { handle };
}
