import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import { createApply } from '../src/apply.js';
import { createJobs } from '../src/jobs.js';
import { createReconciler } from '../src/reconcile.js';
import { webhookRouter } from '../src/webhook.js';
import type { Db, JobStatus, Prediction, Query } from '../src/types.js';

const SECRET = `whsec_${randomBytes(24).toString('base64')}`;
const PREVIOUS = `whsec_${randomBytes(24).toString('base64')}`;

// Signs like Replicate: HMAC-SHA256 over "id.timestamp.body" with the decoded secret, base64
const sign = (secret: string, id: string, timestamp: number, body: string) =>
  `v1,${createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${timestamp}.${body}`).digest('base64')}`;

// The webhook route on a random local port, with a queue that just records what it gets
async function startServer(secrets = [SECRET]) {
  const queued: { id: string; prediction: Prediction }[] = [];
  const app = express().use('/webhooks', webhookRouter({ secrets, enqueue: async (id, prediction) => queued.push({ id, prediction }) }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/replicate`;

  const post = (prediction: Prediction, { id = 'msg_1', secret = SECRET, timestamp = Math.floor(Date.now() / 1000), signature = '' } = {}) => {
    const body = JSON.stringify(prediction);
    return fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': signature || sign(secret, id, timestamp, body),
      },
      body,
    });
  };
  return { queued, post, close: () => server.close() };
}

type JobRow = {
  id: string;
  status: JobStatus;
  prediction_id: string | null;
  output_keys: string[] | null;
  error: string | null;
  started_at: Date | null;
  finished_at: Date | null;
};

// An in-memory database that understands exactly the statements this folder runs.
// Transactions run one at a time and roll back on throw, which is what FOR UPDATE + COMMIT give us here.
function fakeDb() {
  let jobs = new Map<string, JobRow>();
  let events = new Set<string>();
  const updates: string[] = [];
  let chain: Promise<unknown> = Promise.resolve();

  const query: Query = async (sql: string, params: unknown[] = []) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    const result = (rows: any[], rowCount = rows.length) => ({ rows, rowCount });
    const [p0, p1, p2, p3] = params as any[];

    if (s.startsWith('INSERT INTO jobs')) {
      jobs.set(p0, { id: p0, status: 'queued', prediction_id: null, output_keys: null, error: null, started_at: null, finished_at: null });
      return result([], 1);
    }
    if (s.startsWith("UPDATE jobs SET prediction_id = $2, status = 'running'")) {
      Object.assign(jobs.get(p0)!, { prediction_id: p1, status: 'running', started_at: new Date() });
      return result([], 1);
    }
    if (s.startsWith("UPDATE jobs SET status = 'failed'")) {
      Object.assign(jobs.get(p0)!, { status: 'failed', error: p1, finished_at: new Date() });
      return result([], 1);
    }
    if (s.startsWith('SELECT id, status FROM jobs WHERE prediction_id = $1')) {
      return result([...jobs.values()].filter((j) => j.prediction_id === p0).map(({ id, status }) => ({ id, status })));
    }
    if (s.startsWith('SELECT 1 FROM webhook_events')) return result(events.has(p0) ? [{}] : []);
    if (s.startsWith('INSERT INTO webhook_events')) {
      if (events.has(p0)) return result([], 0);
      events.add(p0);
      return result([], 1);
    }
    if (s.startsWith('UPDATE jobs SET status = $2')) {
      const job = jobs.get(p0)!;
      if (['succeeded', 'failed', 'canceled'].includes(job.status)) return result([], 0);
      Object.assign(job, { status: p1, output_keys: p2, error: p3, finished_at: new Date() });
      updates.push(p0);
      return result([], 1);
    }
    if (s.startsWith('SELECT id, prediction_id, started_at FROM jobs')) {
      const cutoff = p0 as Date;
      return result([...jobs.values()].filter((j) => j.status === 'running' && j.started_at! < cutoff));
    }
    throw new Error(`fake db: unexpected SQL: ${s}`);
  };

  const db: Db = {
    query,
    tx: (fn) => {
      const run = chain.then(async () => {
        const snapshot = structuredClone({ jobs, events });
        try {
          return await fn(query);
        } catch (err) {
          ({ jobs, events } = snapshot);
          throw err;
        }
      });
      chain = run.catch(() => {});
      return run;
    },
  };
  return { db, jobs: () => jobs, updates };
}

// Fake S3: remembers what was copied
const fakeStorage = () => {
  const copies: string[] = [];
  const copyOutput = async (jobId: string, output: unknown) => {
    copies.push(jobId);
    return (Array.isArray(output) ? output : [output]).map((_, i) => `reports/${jobId}/${i}`);
  };
  return { copies, copyOutput };
};

// Fake Replicate: predictions you can move between states by hand
const fakeReplicate = () => {
  const predictions = new Map<string, Prediction>();
  let n = 0;
  return {
    predictions,
    createPrediction: async () => {
      const prediction: Prediction = { id: `pred_${++n}`, status: 'starting' };
      predictions.set(prediction.id, prediction);
      return prediction;
    },
    getPrediction: async (id: string) => predictions.get(id)!,
  };
};

// A job that is running on (fake) Replicate, with everything wired
async function setup() {
  const store = fakeDb();
  const storage = fakeStorage();
  const replicate = fakeReplicate();
  const createJob = createJobs({ db: store.db, createPrediction: replicate.createPrediction, webhookUrl: 'https://example.test/webhooks/replicate' });
  const apply = createApply({ db: store.db, copyOutput: storage.copyOutput });
  const job = await createJob('acme/report-writer', { quarter: 'Q3' });
  const job$ = () => store.jobs().get(job.id)!;
  return { store, storage, replicate, apply, job, job$ };
}

const succeeded = (id: string): Prediction => ({ id, status: 'succeeded', output: ['https://replicate.delivery/report.pdf'] });

test('webhook: a valid signature is accepted and queued under its webhook-id', async () => {
  const server = await startServer();
  try {
    const res = await server.post(succeeded('pred_1'), { id: 'msg_ok' });
    assert.equal(res.status, 200);
    assert.deepEqual(server.queued, [{ id: 'msg_ok', prediction: succeeded('pred_1') }]);
  } finally {
    server.close();
  }
});

test('webhook: a bad signature is 401 and nothing is queued', async () => {
  const server = await startServer();
  try {
    const wrongSecret = `whsec_${randomBytes(24).toString('base64')}`;
    assert.equal((await server.post(succeeded('pred_1'), { secret: wrongSecret })).status, 401);
    assert.equal((await server.post(succeeded('pred_1'), { signature: 'v1,not-a-signature' })).status, 401);
    assert.equal(server.queued.length, 0);
  } finally {
    server.close();
  }
});

test('webhook: a timestamp older than 5 minutes is 400, even with a valid signature', async () => {
  const server = await startServer();
  try {
    const res = await server.post(succeeded('pred_1'), { timestamp: Math.floor(Date.now() / 1000) - 600 });
    assert.equal(res.status, 400);
    assert.equal(server.queued.length, 0);
  } finally {
    server.close();
  }
});

test('webhook: during a rotation, the previous secret is still accepted', async () => {
  const server = await startServer([SECRET, PREVIOUS]);
  try {
    assert.equal((await server.post(succeeded('pred_1'), { id: 'msg_old', secret: PREVIOUS })).status, 200);
    // The provider may send both signatures in one header: any match is enough
    const id = 'msg_both';
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify(succeeded('pred_1'));
    const other = `whsec_${randomBytes(24).toString('base64')}`;
    const signature = `${sign(other, id, timestamp, body)} ${sign(SECRET, id, timestamp, body)}`;
    assert.equal((await server.post(succeeded('pred_1'), { id, timestamp, signature })).status, 200);
    assert.equal(server.queued.length, 2);
  } finally {
    server.close();
  }
});

test('apply: the same webhook-id delivered twice is applied once', async () => {
  const { apply, storage, store, job, job$ } = await setup();
  assert.equal(await apply('msg_1', succeeded(job.predictionId)), 'done');
  assert.equal(await apply('msg_1', succeeded(job.predictionId)), 'already-final');
  // A retry racing the first one (job not final yet when it looked) is stopped by the webhook_events row
  store.jobs().get(job.id)!.status = 'running';
  assert.equal(await apply('msg_1', succeeded(job.predictionId)), 'duplicate');

  assert.deepEqual(store.updates, [job.id]);
  assert.deepEqual(storage.copies, [job.id]);
  assert.deepEqual(job$().output_keys, [`reports/${job.id}/0`]);
});

test('apply: a late "processing" after "succeeded" never moves the job back', async () => {
  const { apply, job, job$ } = await setup();
  await apply('msg_done', succeeded(job.predictionId));
  assert.equal(await apply('msg_late', { id: job.predictionId, status: 'processing' }), 'already-final');
  assert.equal(job$().status, 'succeeded');
});

test('apply: a non-terminal prediction leaves the job running', async () => {
  const { apply, job, job$ } = await setup();
  assert.equal(await apply('msg_start', { id: job.predictionId, status: 'processing' }), 'running');
  assert.equal(job$().status, 'running');
});

test('reconcile: finishes a job whose webhook never arrived, and alerts on jobs close to the 1-hour deletion', async () => {
  const { store, storage, replicate, apply, job, job$ } = await setup();
  const alerts: string[] = [];
  const reconcile = createReconciler({ db: store.db, getPrediction: replicate.getPrediction, apply, alert: (m) => alerts.push(m) });

  // Quiet for 3 minutes: too early to ask
  job$().started_at = new Date(Date.now() - 3 * 60_000);
  assert.deepEqual(await reconcile(), { checked: 0, finished: 0 });

  // Replicate finished it, but the webhook was lost
  replicate.predictions.set(job.predictionId, succeeded(job.predictionId));
  job$().started_at = new Date(Date.now() - 6 * 60_000);
  assert.deepEqual(await reconcile(), { checked: 1, finished: 1 });
  assert.equal(job$().status, 'succeeded');
  assert.deepEqual(storage.copies, [job.id]);

  // A second job still running after 56 minutes: nothing to apply, but somebody should know
  const createJob = createJobs({ db: store.db, createPrediction: replicate.createPrediction, webhookUrl: 'https://example.test/webhooks/replicate' });
  const slow = await createJob('acme/report-writer', {});
  store.jobs().get(slow.id)!.started_at = new Date(Date.now() - 56 * 60_000);
  replicate.predictions.set(slow.predictionId, { id: slow.predictionId, status: 'processing' });
  assert.deepEqual(await reconcile(), { checked: 1, finished: 0 });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], new RegExp(slow.id));
});

test('webhook + apply: Replicate retrying after our 200 still finishes the job once', async () => {
  const { apply, store, job } = await setup();
  const server = await startServer();
  try {
    // Same webhook-id twice; this fake queue keeps both, as BullMQ does once the first job was removed
    await server.post(succeeded(job.predictionId), { id: 'msg_retry' });
    await server.post(succeeded(job.predictionId), { id: 'msg_retry' });
    const results = [];
    for (const { id, prediction } of server.queued) results.push(await apply(id, prediction));
    assert.deepEqual(results, ['done', 'already-final']);
    assert.equal(store.updates.length, 1);
  } finally {
    server.close();
  }
});
