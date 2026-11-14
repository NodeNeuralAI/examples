# V8: Your LLM API key will leak. Make it cheap when it does

Video: [Node & Neural](https://www.youtube.com/@NodeNeuralAI) (link to the episode once it is published)

A provider API key in an app is a blank check: whoever copies it from a frontend bundle, a public repo or a CI log can run the most expensive model as fast as the provider allows, and the bill is yours. Here the provider key lives in one place, a small proxy. Each app gets its own key with a list of models, a rate limit, a daily budget and an hourly spending alarm. A leaked app key costs a few dollars and gets suspended; the provider key never leaves the proxy.

```
app (app key nn_live_…) → POST /v1/chat/completions
          ↓
proxy     1. key: hash lookup · active?                         401 / 403
          2. model on the key's list?                           403
          3. rate: N requests per minute                        429
          4. max_tokens capped to the key's limit
          5. reserve the worst case (whole prompt + max_tokens) against today's budget   429
          ↓
provider (real key, only here) → real usage → settle: swap the reservation for the real cost
          ↓
watch     spend in the last hour > hourly alert → key suspended + alert
```

| File | What it does |
|---|---|
| `src/proxy.ts` | `handle(bearer, request)`: key, model, rate, cap, reserve, forward, settle, watch |
| `src/store.ts` | Keys, the budget ledger and the request log in Postgres (one atomic `UPDATE` per reservation), plus an in-memory version for the tests |
| `src/prices.ts` | Prices per model, a conservative token estimate, the worst-case cost of a call |
| `src/rate.ts` | Sliding-window rate limit per key |
| `src/keys.ts` | `nn_live_` secrets (scannable prefix); only the SHA-256 is stored |
| `src/upstream.ts` | Any OpenAI-compatible endpoint, and a fake provider for the tests and the demo |
| `src/server.ts` | The HTTP proxy: `POST /v1/chat/completions`, fails closed |
| `src/keys-cli.ts` | Create, list, suspend, revoke and re-activate app keys |
| `src/demo.ts` | The requests from the video's quiz and the stolen-key replay, with a fake clock |
| `schema.sql` | `app_keys`, `key_spend`, `key_charges`, `proxy_requests` |

## Run it

```bash
npm test                # 12 tests, no database, no provider
npm run demo            # quiz: forwarded · 403 model · capped to 1,024 · 60 ok + 340 × 429; stolen key suspended at ~$5
cp .env.example .env    # the proxy's database and the provider key
npm install
npm run migrate
npm run keys -- create support-bot small-model 50 5     # prints the app key once
npm start               # apps use http://localhost:8787/v1 with their app key as the API key
npm run keys -- list
npm run keys -- suspend <id>
```

## Notes

- Set a hard limit at the provider too. The proxy protects app keys; the provider's own budget cap (or a billing alert that disables the project) is the backstop if the proxy's key leaks.
- The reservation is the worst case on purpose: the whole prompt (estimated at ~3 characters per token, which overestimates) plus every output token the call may produce. A call that would not fit is refused before the provider sees it, and concurrent calls can't overspend, because each one holds its worst case until it settles. Near the limit this refuses some calls that would have fit; that is the price.
- Budgets reset at 00:00 UTC (`key_spend.day`). Change `day()` in `store.ts` if you want local time.
- The hourly alert is a fixed number per key (`hourly_alert_usd`), set from what the app normally spends: a support bot that spends $0.50 an hour gets an alert at $5. A key suspended by the alarm stays suspended until a person re-activates it.
- Streaming is refused in this example. To support it, forward the stream, count output tokens as they arrive and cut the stream when the reservation is used up.
- The rate limit lives in each proxy process. With more than one instance, divide the limit by the instance count or move the window to Redis. The budget is already shared through Postgres.
- The proxy fails closed: if the database is down, no call goes out. If an outage of the proxy is worse for you than an unbounded bill, run two instances, not a bypass.
- Browser apps: never ship any key to a frontend, not even an app key. Put the proxy (or your backend) behind your own user session and give each user their own budget.
- Prices in `src/prices.ts` are illustrative. Copy your provider's current prices, and add every model you allow.
- The incident in the video (a stolen key, about $82,000 in 48 hours, against a usual bill of about $180 a month) is from public reports (February 2026) and simplified.
