// Starts one long-running job. With server + worker running and PUBLIC_URL reachable, watch it finish via webhook;
// stop the server instead and `npm run reconcile` finishes it from Replicate's state.
// Usage: npm run demo -- <owner/model[:version]> '<input JSON>'
import { config } from './config.js';
import { db, pool } from './db.js';
import { createJobs } from './jobs.js';
import { replicate } from './replicate.js';

const [model = 'black-forest-labs/flux-schnell', input = '{"prompt":"a quarterly sales report cover, flat design"}'] = process.argv.slice(2);

const createJob = createJobs({
  db,
  createPrediction: (options) => replicate.predictions.create(options),
  webhookUrl: config.webhookUrl(),
});

const job = await createJob(model, JSON.parse(input));
console.log(`job ${job.id} running as prediction ${job.predictionId}`);
console.log(`webhook → ${config.webhookUrl()}`);
console.log(`check it: SELECT status, output_keys FROM jobs WHERE id = '${job.id}';`);
await pool.end();
