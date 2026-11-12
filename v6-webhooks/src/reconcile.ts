// Webhooks are a hint; the provider is the truth. Every 5 minutes, ask Replicate about jobs that went quiet.
import { createApply, type Applied } from './apply.js';
import { db } from './db.js';
import { replicate } from './replicate.js';
import { copyOutput } from './storage.js';
import type { Db, Prediction } from './types.js';

const EVERY_MS = 5 * 60_000;
// Running longer than this without a webhook: go and ask
const QUIET_MS = 5 * 60_000;
// Replicate deletes API outputs after an hour: past this, someone should look now, not tomorrow
const ALERT_MS = 55 * 60_000;

type Deps = {
  db: Db;
  getPrediction: (id: string) => Promise<Prediction>;
  apply: (eventId: string | null, prediction: Prediction) => Promise<Applied>;
  alert?: (message: string) => void;
  now?: () => number;
};

type RunningJob = { id: string; prediction_id: string; started_at: Date };

export function createReconciler({ db, getPrediction, apply, alert = console.warn, now = Date.now }: Deps) {
  return async function reconcile() {
    const { rows } = await db.query<RunningJob>(
      `SELECT id, prediction_id, started_at FROM jobs
       WHERE status = 'running' AND started_at < $1
       ORDER BY started_at LIMIT 100`,
      [new Date(now() - QUIET_MS)],
    );

    let finished = 0;
    for (const job of rows) {
      let result: Applied | 'error';
      try {
        // eventId null: no dedup row, the job's own state (and its row lock) is what keeps this safe
        result = await apply(null, await getPrediction(job.prediction_id));
      } catch (err) {
        console.error(`reconcile ${job.id}: ${err}`);
        result = 'error';
      }
      if (result === 'done') finished++;

      const age = now() - new Date(job.started_at).getTime();
      if (result !== 'done' && result !== 'already-final' && age > ALERT_MS) {
        // Send this to your pager / Slack in production
        alert(`Job ${job.id} (prediction ${job.prediction_id}) unresolved after ${Math.round(age / 60_000)} min`);
      }
    }
    return { checked: rows.length, finished };
  };
}

if (import.meta.main) {
  // One instance is enough; two are still safe, because apply() locks the job row.
  const reconcile = createReconciler({
    db,
    getPrediction: (id) => replicate.predictions.get(id),
    apply: createApply({ db, copyOutput }),
  });
  const tick = async () => {
    const { checked, finished } = await reconcile().catch((err) => (console.error(err), { checked: 0, finished: 0 }));
    console.log(`reconcile: ${checked} quiet job(s), ${finished} finished from Replicate's state`);
  };
  await tick();
  setInterval(tick, EVERY_MS);
}
