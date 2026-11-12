import { Queue } from 'bullmq';
import { config } from './config.js';

const url = new URL(config.redisUrl);
export const connection = { host: url.hostname, port: Number(url.port || 6379), password: url.password || undefined };

export const QUEUE = 'replicate-webhooks';

// The webhook already got its 200: from here on, retries are ours (a download that fails, a DB that's down).
export const queue = new Queue(QUEUE, {
  connection,
  defaultJobOptions: { attempts: 8, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: 1_000, removeOnFail: 5_000 },
});
