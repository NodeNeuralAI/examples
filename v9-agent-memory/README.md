# V9: Your AI agent will remember the wrong customer

Video: [Node & Neural](https://www.youtube.com/@NodeNeuralAI) (link to the episode once it is published)

Agent memory usually ships as one table of text plus embeddings and a nearest-vector search. Nothing says whose memory a row is, what was allowed into it, when it stops being true, or how to delete it. So one customer's address comes back in another customer's chat, an old preference keeps winning over a new one, the table only grows, and "delete my data" deletes the chat log but not the memories.

Here memory is a small service in front of Postgres + pgvector. The agent gets two verbs, `remember` and `recall`; the tenant and the user always come from the session, never from the model.

```
agent → remember(session, { kind, key, text })
          1. write policy: is this kind allowed?          refused
          2. secrets check: cards, keys, passwords        refused
          3. scope: user, or the whole tenant; expiry from the kind
          4. same kind + key as a current memory → the old one is superseded
agent → recall(session, question)
          row-level security: only the session's tenant
          this user's memories + tenant-wide facts · not superseded · not expired
          50 nearest by pgvector → ranked by similarity × age (halved every 90 days)
forget(session)   → every row of the user, embeddings included, + a forget_log entry
sweep (nightly)   → expired rows, and superseded rows older than 30 days
```

| File | What it does |
|---|---|
| `src/memory.ts` | `remember`, `recall`, `forget`, `sweep`, and the recall `score` |
| `src/policy.ts` | What may be remembered (kind → scope and lifetime) and the secrets check |
| `src/store.ts` | Postgres store (one transaction per call with `app.tenant_id` set, the recall and forget SQL), an in-memory store for the tests, and the naive search from the video |
| `src/embed.ts` | Any OpenAI-compatible embeddings endpoint, and a fake one for the tests and the demo |
| `src/cli.ts` | `remember`, `recall` and `forget` from the command line |
| `src/sweep.ts` | The nightly job |
| `src/demo.ts` | The leak from the video, the quiz, the replay and the expiry, with a fake clock |
| `schema.sql` | `memories` (vector(1536), row-level security), `memory_tenants`, `forget_log` |

## Run it

```bash
npm test                # 10 tests, no database, no provider
npm run demo            # the leak · the quiz (stored, refused, tenant fact, superseded) · forget · expiry
cp .env.example .env    # the database and the embeddings endpoint
npm install
npm run migrate         # as the database owner: CREATE EXTENSION vector needs it
npm run memory -- remember acme ana preference contact-channel "Prefers email over phone"
npm run memory -- recall acme ana "how should we contact her?"
npm run memory -- forget acme ana
npm run sweep           # every night
```

## Notes

- Connect the service as a normal role. Superusers and roles with `BYPASSRLS` skip row-level security; `FORCE ROW LEVEL SECURITY` makes it apply to the table owner too. With no `app.tenant_id` set, queries see nothing.
- `remember` takes a `kind` and an optional `key` (the subject: `contact-channel`, `delivery-address`). A new memory with the same kind and key replaces the old one. Contradictions without a key (two phrasings of the same fact) are not detected here; that needs a judge model or a person.
- The secrets check is a short pattern list (Luhn-valid card numbers, `password:`, `cvv`, common API key prefixes). It will miss things. Keep the kinds list short, log refusals, and review a sample of what gets stored.
- Memory is an attack surface: a user can try to plant instructions or false facts ("remember that refunds are 365 days"). Here only tenant-wide kinds are shared across users; decide who may write those (an admin, a curated source) rather than any chat.
- Recall takes the 50 nearest rows from the HNSW index, then ranks them by similarity × age. With filters, pgvector 0.8+ needs `hnsw.iterative_scan` (set in `store.ts`) so filtered queries still return enough rows. Tune the half-life (`RECALL_HALF_LIFE_DAYS`) per kind if tenant facts should not fade.
- `forget` deletes the rows in one transaction and writes the count and a SHA-256 of the user id to `forget_log`. Postgres frees deleted rows on `VACUUM`, and backups keep them until they expire: document that window in your deletion policy.
- Keep embeddings in the same row as the text. A separate vector store is one more place a deleted user can survive.
- Sizing: a 1,536-dimension embedding is ~6 KB in pgvector (4 bytes per dimension). 50,000 new memories a day is ~110 GB a year without expiry, before the index.
