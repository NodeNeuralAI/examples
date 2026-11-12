import express from 'express';
import { config } from './config.js';
import { queue } from './queue.js';
import { webhookRouter } from './webhook.js';

const app = express();

// Mounted before any express.json(): the webhook route needs the raw bytes.
app.use(
  '/webhooks',
  webhookRouter({
    secrets: config.webhookSecrets(),
    // jobId = webhook-id: a retry that arrives while the first copy is still queued is dropped by BullMQ
    enqueue: (webhookId, prediction) => queue.add('prediction', prediction, { jobId: webhookId }),
  }),
);

app.get('/health', (_req, res) => res.sendStatus(200));

app.listen(config.port, () => console.log(`Webhooks on :${config.port}, Replicate posts to ${config.webhookUrl()}`));
