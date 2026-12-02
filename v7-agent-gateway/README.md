# V7: Give an AI agent production access without losing your database

Video: [An AI Agent Deleted Prod in 9 Seconds. Here's the Fix](https://www.youtube.com/watch?v=5f87NBEnU60)

An agent with a full-access token is one wrong guess away from deleting production. Here the agent holds no credentials at all. Every tool call goes through a gateway that looks up what the call really touches, measures the change without making it, and then runs it, holds it for a person, or refuses it with a reason. Whatever runs, runs with a credential made for that one call.

```
model → tool call {tool, args, reason}
          ↓
gateway   1. effect: read · write · destructive         (from the call: the SQL keyword, the tool)
          2. target: env + resource                     (looked up: database registry, cloud API; never the agent's label)
          3. preview: what would change                 (dry run in a rolled-back transaction, a describe call)
          4. policy: read → allow · staging → allow · prod destructive → deny · prod > 100 rows → deny · prod write → ask
          5. audit row (always, before anything runs)
          ↓
allow → credential for this call (role, scope, 5 min) → tool.run
ask   → agent_approvals (exact change, 15 min) → person approves → re-check: same target, same change? → run once
deny  → reason back to the model as a normal tool result
```

| File | What it does |
|---|---|
| `src/gateway.ts` | `execute(call)` and `executeApproved(id)`: look up, measure, decide, audit, issue the credential, run |
| `src/policy.ts` | `decide(effect, target, preview)`: the whole policy, 6 lines |
| `src/sql.ts` | The `sql` tool: database registry from `.env`, effect by first keyword, dry run under the agent role, `SET LOCAL ROLE` + 5 s timeout |
| `src/cloud.ts` | The `delete_volume` tool over a provider interface, and an in-memory provider where a volume named `staging-cache` is mounted by production |
| `src/store.ts` | Audit log and approvals in the gateway's own Postgres (and an in-memory version for the tests) |
| `src/agent.ts` | A Bedrock model with these tools: a refusal comes back as a tool result, with a 10-step limit |
| `src/demo.ts` | The calls from the video's quiz, replayed through the gateway with no model |
| `src/approvals-cli.ts` | List pending changes, approve or reject them |
| `schema.sql` | Sample `orders`, `agent_actions`, `agent_approvals`, and the `agent_read` / `agent_write` / `agent_admin` roles |

## Run it

```bash
cp .env.example .env    # two app databases (production, staging) and the gateway's database
npm install
npm test                # policy, the volume from the video, approvals, expiry, credential scope (no database)
npm run migrate         # schema, roles and 500 sample orders in each app database
npm run demo            # read → done · refund → pending · delete volume → denied · 500-row update → denied · staging → done
npm run approvals       # what is waiting, with the exact change
npm run approvals -- approve <id>
npm run agent -- "Orders in staging fail with a credential mismatch on the cache volume. Fix it."
```

## Notes

- The agent's process holds no secrets. If its shell has a cloud token in an env var or `~/.config`, the gateway is decoration: the agent can call the API directly. Run agents where the only way out is the gateway.
- The environment comes from the resource. `delete_volume` asks the provider where the volume is mounted; the `sql` tool reads it from the `DATABASES` registry. Names like `staging-cache` and arguments like `env: "staging"` change nothing.
- Two layers for SQL: the policy decides from the first keyword, and the database role decides what can run at all. In production no agent role has `DELETE` or `TRUNCATE` (see `migrate.ts`), so a statement that fools the classifier still ends in "permission denied".
- The dry run executes the statement under the agent's role and rolls back. That counts rows exactly, but it also fires triggers and advances sequences; use `EXPLAIN` instead if your writes have side effects outside the database.
- An approval covers one change. When someone approves, the gateway measures again; if the target or the row count changed, the approval is void and the agent has to ask again. Approvals expire after 15 minutes.
- Keep asks rare. If people approve dozens a day they stop reading them. Tune `MAX_ROWS` and move routine writes to dedicated tools (`refund_order(id)`) instead of raw SQL.
- Backups belong outside the blast radius: another account, with object lock or a retention policy no agent role can change. Not included here, because it is provider configuration, not code.
- The demo's cloud provider is in memory. Real providers (Railway, AWS, Fly) have their own APIs and token scopes; implement `CloudApi` for yours and give the gateway the narrowest token they offer.
- The incident in the video is reconstructed from public reports (April 2026) and simplified; the IDs and names are illustrative.
