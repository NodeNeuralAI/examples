import { createHmac, timingSafeEqual } from 'node:crypto';
import express, { Router } from 'express';
import type { Prediction } from './types.js';

// Replicate signs with the Standard Webhooks scheme. Older than this and we treat it as a replay.
const TOLERANCE_SECONDS = 300;

type Deps = {
  // Current secret first; during a rotation, the previous one too
  secrets: string[];
  // Must be fast and idempotent on webhookId: BullMQ's jobId in production
  enqueue: (webhookId: string, prediction: Prediction) => Promise<unknown>;
  now?: () => number;
};

// "whsec_<base64>": the key is the decoded bytes, not the string
const keyOf = (secret: string) => Buffer.from(secret.replace(/^whsec_/, ''), 'base64');

export function verifySignature(secrets: string[], id: string, timestamp: string, body: Buffer, header: string) {
  const signed = Buffer.concat([Buffer.from(`${id}.${timestamp}.`), body]);
  // The header is a space-separated list ("v1,<sig> v1,<sig>"): one entry per active secret on their side
  const received = header
    .split(' ')
    .filter((entry) => entry.startsWith('v1,'))
    .map((entry) => Buffer.from(entry.slice(3), 'base64'));

  return secrets.some((secret) => {
    const expected = createHmac('sha256', keyOf(secret)).update(signed).digest();
    // timingSafeEqual throws on different lengths, so check that first
    return received.some((sig) => sig.length === expected.length && timingSafeEqual(sig, expected));
  });
}

export function webhookRouter({ secrets, enqueue, now = Date.now }: Deps) {
  const router = Router();

  // Raw body: the signature covers the exact bytes, and JSON.parse + stringify would change them.
  router.post('/replicate', express.raw({ type: '*/*' }), async (req, res) => {
    const id = req.get('webhook-id');
    const timestamp = req.get('webhook-timestamp');
    const signature = req.get('webhook-signature');
    if (!id || !timestamp || !signature || !Buffer.isBuffer(req.body)) return res.sendStatus(400);

    const age = Math.abs(now() / 1000 - Number(timestamp));
    if (!(age <= TOLERANCE_SECONDS)) return res.sendStatus(400); // also catches a timestamp that isn't a number

    if (!verifySignature(secrets, id, timestamp, req.body, signature)) return res.sendStatus(401);

    let prediction: Prediction;
    try {
      prediction = JSON.parse(req.body.toString('utf8'));
    } catch {
      return res.sendStatus(400);
    }

    // No database, no S3, no model calls here: Replicate expects a 2xx within a few seconds.
    // If the enqueue fails we answer 500 and Replicate retries (terminal events only, for about a minute).
    await enqueue(id, prediction);
    res.sendStatus(200);
  });

  return router;
}
