import { isFinal, isTerminal, jobStatusOf, type Db, type Prediction, type Query } from './types.js';

type Deps = {
  db: Db;
  // Copies the prediction output to our bucket and returns the keys (storage.ts in production)
  copyOutput: (jobId: string, output: unknown) => Promise<string[]>;
};

export type Applied = 'done' | 'duplicate' | 'already-final' | 'running';

type JobRow = { id: string; status: string };

export class UnknownPrediction extends Error {}

const findJob = async (query: Query, predictionId: string, lock = false) => {
  const { rows } = await query<JobRow>(
    `SELECT id, status FROM jobs WHERE prediction_id = $1${lock ? ' FOR UPDATE' : ''}`,
    [predictionId],
  );
  // A webhook can beat jobs.ts to storing the prediction id: throwing makes the queue retry with backoff.
  if (!rows[0]) throw new UnknownPrediction(`No job for prediction ${predictionId} (yet)`);
  return rows[0];
};

// The one place a job changes state. Webhooks (eventId = webhook-id) and the reconciler (eventId = null)
// both end up here, so a retry, a late event or a race between the two can't apply anything twice.
export function createApply({ db, copyOutput }: Deps) {
  return async function apply(eventId: string | null, prediction: Prediction): Promise<Applied> {
    // 1. The slow part, outside the transaction: copy the output before Replicate deletes it (1 hour).
    // Holding a row lock during a download would block the reconciler and every other event for this job.
    // Trade-off: two deliveries racing here can both copy. Same key, same bytes, so the second copy is harmless,
    // and the transaction below still lets only one of them finish the job.
    let keys: string[] | null = null;
    if (prediction.status === 'succeeded') {
      const job = await findJob(db.query, prediction.id);
      if (isFinal(job.status)) return 'already-final';
      if (eventId && (await db.query('SELECT 1 FROM webhook_events WHERE id = $1', [eventId])).rows.length) return 'duplicate';
      keys = await copyOutput(job.id, prediction.output);
    }

    // 2. The decision, in one short transaction
    return db.tx(async (query) => {
      if (eventId) {
        const inserted = await query('INSERT INTO webhook_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [eventId]);
        if (inserted.rowCount === 0) return 'duplicate'; // a retry of an event we already applied
      }

      // Serializes this job: a webhook and the reconciler can't both get past this line at once
      const job = await findJob(query, prediction.id, true);
      if (isFinal(job.status)) return 'already-final'; // late or out of order: never move backwards
      if (!isTerminal(prediction.status)) return 'running';

      const error = prediction.error == null ? null : String(prediction.error);
      // The status condition is a second guard: even without the lock, a final job can't be overwritten
      await query(
        `UPDATE jobs SET status = $2, output_keys = $3, error = $4, finished_at = now()
         WHERE id = $1 AND status NOT IN ('succeeded', 'failed', 'canceled')`,
        [job.id, jobStatusOf(prediction.status), keys, error],
      );
      return 'done';
    });
  };
}
