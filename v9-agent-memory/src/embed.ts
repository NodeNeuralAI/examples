import { createHash } from 'node:crypto';
import type { Embed } from './types.js';

export const DIMENSIONS = 1536; // must match vector(1536) in schema.sql

// Any OpenAI-compatible embeddings endpoint
export function httpEmbed(
  url = process.env.EMBEDDINGS_URL,
  apiKey = process.env.EMBEDDINGS_API_KEY,
  model = process.env.EMBEDDINGS_MODEL ?? 'text-embedding-3-small',
): Embed {
  if (!url || !apiKey) throw new Error('Missing EMBEDDINGS_URL or EMBEDDINGS_API_KEY in .env');
  return async (text) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, input: text }),
      signal: AbortSignal.timeout(30_000),
    });
    const body: any = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${body?.error?.message ?? ''}`.trim());
    const v: number[] = body.data[0].embedding;
    if (v.length !== DIMENSIONS) throw new Error(`expected ${DIMENSIONS} dimensions, got ${v.length}`);
    return v;
  };
}

// For the tests and the demo: a bag of words hashed into the same 1,536 dimensions.
// Texts that share words are close, which is all the examples need. No network, no cost.
const STOP = new Set(['a', 'an', 'the', 'is', 'my', 'to', 'of', 'and', 'or', 'not', 'her', 'his', 'me', 'i', 'it', 'what', 'where', 'which', 'on', 'in', 'for', 'over', 's']);

export const fakeEmbed: Embed = async (text) => {
  const v = new Array<number>(DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const raw of words) {
    if (STOP.has(raw)) continue;
    // plural → singular, enough for the examples: addresses → address, orders → order
    const w = raw.endsWith('sses') ? raw.slice(0, -2) : raw.endsWith('ss') || raw.length < 4 || !raw.endsWith('s') ? raw : raw.slice(0, -1);
    v[createHash('sha256').update(w).digest().readUInt32BE(0) % DIMENSIONS] += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
};

export const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};
