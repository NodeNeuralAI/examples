# V6: Long-running AI jobs with webhooks you can trust

Video: [Long-Running AI Jobs: Webhooks You Can Trust](https://www.youtube.com/watch?v=_Arkjh6IaZ4)

A report takes minutes on Replicate, so nobody waits on an open request. We start the prediction, store the job, and let Replicate call us back. The callback is verified, acknowledged in milliseconds and applied by a worker that can't apply anything twice or backwards. A reconciler asks Replicate directly about any job that went quiet, because a webhook can always get lost.

```
demo/app → jobs.ts: INSERT job (queued) → Replicate predictions.create (webhook, filter: completed) → job running
Replicate → POST /webhooks/replicate → timestamp ≤ 5 min → HMAC (current or previous secret) → BullMQ (jobId = webhook-id) → 200
                                                   ↓
                     worker → apply(webhook-id, prediction)
                                1. succeeded? copy output to S3 (reports/<jobId>/…)      ← outside the lock
                                2. one transaction: webhook_events dedup → lock job row →
                                   final already? stop · still running? stop · else UPDATE … WHERE not final
every 5 min → reconcile: jobs running > 5 min → GET prediction → apply(null, prediction); > 55 min → alert
```

| File | What it does |
|---|---|
| `src/webhook.ts` | `POST /replicate`: raw body, timestamp window, signature over `id.timestamp.body` (any `v1,` entry, any of our secrets), enqueue, 200 |
| `src/apply.ts` | `apply(eventId, prediction)`: the only place a job changes state; dedup, row lock, never backwards, S3 copy before the 1-hour deletion |
| `src/reconcile.ts` | Every 5 minutes: asks Replicate about quiet jobs and applies the answer; alerts on jobs close to the 1-hour mark |
| `src/jobs.ts` | `createJob`: job row first, then the prediction with `webhook` and `webhook_events_filter: ['completed']` |
| `src/storage.ts` | Copies the output (a URL, a list of URLs, or plain JSON) to `S3_BUCKET` under `reports/<jobId>/` |
| `src/worker.ts` | BullMQ worker: `apply(job.id, job.data)`, with retries and backoff |
| `src/server.ts` | Express app: mounts the webhook route before any JSON parser |
| `src/db.ts` | pg pool and the transaction helper |
| `src/demo.ts` | Starts one job against Replicate |
| `schema.sql` | `jobs` and `webhook_events` |

## Run it

```bash
cp .env.example .env    # Replicate token and webhook secret, Postgres, Redis, S3 bucket, public URL
docker run -d -p 6379:6379 valkey/valkey   # or any Redis
npm install
npm test                # signatures, dedup, ordering and the reconciler, with fakes (no network)
npm run migrate
npm run server          # terminal 1
npm run worker          # terminal 2
npm run reconcile       # terminal 3
npm run demo -- black-forest-labs/flux-schnell '{"prompt":"a quarterly sales report cover"}'
```

To see the reconciler earn its keep, stop the server before the prediction finishes: the webhook fails, and within about 10 minutes `npm run reconcile` finishes the job from Replicate's own state.

## Notes

- Webhooks are a hint; the provider is the truth. Every webhook can be late, duplicated, out of order or never arrive, so the reconciler is not optional, and both paths go through the same `apply`.
- Replicate retries only terminal webhooks (`completed`), for about a minute, and expects a 2xx within a few seconds. That's why the handler does nothing but verify and enqueue: retries after the 200 are the queue's job.
- Outputs of predictions created through the API are deleted after an hour. Copy them as soon as the job succeeds, and treat the 55-minute alert as "look at this now".
- Take the raw body. The signature covers the exact bytes, so `express.raw` runs on this route and no JSON parser runs before it.
- Rotation: put the new secret in `REPLICATE_WEBHOOK_SECRET` and the old one in `REPLICATE_WEBHOOK_SECRET_PREVIOUS`; both verify until you remove the old one.
- BullMQ's `jobId` drops a duplicate only while the first job is still kept (`removeOnComplete`); the `webhook_events` table is what makes it permanent. Prune rows older than a few days.
- A webhook can arrive before `jobs.ts` stores the prediction id. `apply` then throws and the queue retries it a few seconds later.
- Not included: jobs stuck in `queued` (the process died between the insert and `predictions.create`) and a sweeper for them, and the API your app uses to read job status.
- The numbers in the video (durations, retry windows, volumes) are illustrative; check Replicate's docs for the current limits.
