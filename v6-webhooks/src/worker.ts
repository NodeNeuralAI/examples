import { Worker } from 'bullmq';
import { createApply } from './apply.js';
import { db } from './db.js';
import { connection, QUEUE } from './queue.js';
import { copyOutput } from './storage.js';
import type { Prediction } from './types.js';

const apply = createApply({ db, copyOutput });

// job.id is the webhook-id (set in server.ts): the dedup key for apply()
new Worker<Prediction>(
  QUEUE,
  async (job) => {
    const result = await apply(job.id!, job.data);
    console.log(`${job.id} prediction ${job.data.id} ${job.data.status}: ${result}`);
    return result;
  },
  { connection, concurrency: 5 },
);

console.log('Webhook worker started');
