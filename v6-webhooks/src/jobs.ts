import { randomUUID } from 'node:crypto';
import type { Db, Prediction } from './types.js';

type CreatePrediction = (
  options: { input: object; webhook: string; webhook_events_filter: ['completed'] } & ({ version: string } | { model: string }),
) => Promise<Prediction>;

type Deps = { db: Db; createPrediction: CreatePrediction; webhookUrl: string };

// "owner/name" for official models, "owner/name:version" (or a bare version id) for the rest
const target = (model: string) => (model.includes('/') && !model.includes(':') ? { model } : { version: model.split(':').pop()! });

export function createJobs({ db, createPrediction, webhookUrl }: Deps) {
  return async function createJob(model: string, input: object) {
    // The row exists before the prediction does: if we crash in between, there's a trace of it.
    const id = randomUUID();
    await db.query(`INSERT INTO jobs (id, status) VALUES ($1, 'queued')`, [id]);

    let prediction: Prediction;
    try {
      // Only "completed": the one event we act on, and the only kind Replicate retries
      prediction = await createPrediction({ ...target(model), input, webhook: webhookUrl, webhook_events_filter: ['completed'] });
    } catch (err) {
      await db.query(`UPDATE jobs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [id, String(err)]);
      throw err;
    }

    // From here the reconciler watches it too, in case the webhook never arrives
    await db.query(`UPDATE jobs SET prediction_id = $2, status = 'running', started_at = now() WHERE id = $1`, [id, prediction.id]);
    return { id, predictionId: prediction.id };
  };
}
