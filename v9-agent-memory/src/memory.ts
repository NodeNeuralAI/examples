import { looksSecret, policy as defaultPolicy } from './policy.js';
import type { Candidate, Embed, MemoryStore, Recalled, Rule, Session } from './types.js';

const DAY = 86_400_000;

export type RememberResult = { stored: string; replaced?: string } | { refused: string };

// The agent gets two verbs, remember and recall, and never a connection to the table.
// The tenant and the user always come from the session, never from the model.
export function createMemory(deps: {
  store: MemoryStore;
  embed: Embed;
  now?: () => Date;
  policy?: Record<string, Rule>;
  halfLifeDays?: number;
  historyDays?: number;
}) {
  const { store, embed } = deps;
  const now = deps.now ?? (() => new Date());
  const policy = deps.policy ?? defaultPolicy;
  const halfLifeDays = deps.halfLifeDays ?? 90;
  const historyDays = deps.historyDays ?? 30;

  async function remember(s: Session, c: Candidate): Promise<RememberResult> {
    const rule = policy[c.kind]; // what this agent may remember
    if (!rule) return { refused: `kind ${c.kind} is not allowed` };
    if (looksSecret(c.text)) return { refused: 'secrets are never memories' }; // cards, keys, passwords
    const userId = rule.scope === 'user' ? s.userId : null; // tenant-wide facts have no user
    const at = now();
    const embedding = await embed(c.text);

    return store.asTenant(s.tenantId, async (db) => {
      const old = c.key ? await db.current(userId, c.kind, c.key) : undefined; // same subject?
      const row = await db.insert({
        id: crypto.randomUUID(),
        userId,
        kind: c.kind,
        key: c.key ?? null,
        text: c.text,
        embedding,
        createdAt: at,
        expiresAt: new Date(at.getTime() + rule.ttlDays * DAY),
      });
      if (old) await db.supersede(old.id, row.id, at); // the old fact stops matching
      return { stored: row.id, replaced: old?.id };
    });
  }

  async function recall(s: Session, query: string, limit = 5): Promise<Recalled[]> {
    const embedding = await embed(query);
    return store.asTenant(s.tenantId, (db) => db.recall(s.userId, embedding, now(), halfLifeDays, limit));
  }

  // Right to be forgotten: every memory of this user, embeddings included, in one transaction
  const forget = (s: Session) => store.asTenant(s.tenantId, (db) => db.forgetUser(s.userId, now()));

  // Nightly: expired rows and old history, tenant by tenant (row-level security stays on)
  async function sweep() {
    let expired = 0;
    let superseded = 0;
    for (const tenantId of await store.tenants()) {
      const r = await store.asTenant(tenantId, (db) => db.sweep(now(), historyDays));
      expired += r.expired;
      superseded += r.superseded;
    }
    return { expired, superseded };
  }

  return { remember, recall, forget, sweep };
}

// Meaning times age: a memory's similarity is halved every `halfLifeDays`.
// The Postgres store computes the same thing in SQL.
export function score(similarity: number, createdAt: Date, now: Date, halfLifeDays: number) {
  const ageDays = (now.getTime() - createdAt.getTime()) / DAY;
  return similarity * Math.pow(0.5, ageDays / halfLifeDays);
}
