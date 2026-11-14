import { createServer } from 'node:http';
import { createProxy } from './proxy.js';
import { rateLimiter } from './rate.js';
import { pgStore } from './store.js';
import { httpUpstream } from './upstream.js';

// Apps point their OpenAI-compatible client at http://<proxy>/v1 with their own app key.
const proxy = createProxy({
  store: pgStore(),
  upstream: httpUpstream(),
  rate: rateLimiter(),
  alert: async (message) => {
    console.warn(`[alert] ${message}`);
    const hook = process.env.ALERT_WEBHOOK_URL;
    if (hook) await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: message }) }).catch(() => {});
  },
});

const MAX_BODY = 1_000_000;

createServer(async (req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send(404, { error: { message: 'not found' } });

  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) return send(413, { error: { message: 'body too large' } });
  }
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return send(400, { error: { message: 'invalid JSON' } });
  }
  if (body.stream) return send(400, { error: { message: 'streaming is not supported by this example proxy' } });

  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  try {
    const reply = await proxy.handle(bearer, body);
    send(reply.status, reply.body);
  } catch (err) {
    console.error(err);
    send(503, { error: { message: 'proxy unavailable' } }); // fail closed: no budget check, no call
  }
}).listen(Number(process.env.PORT ?? 8787), () => console.log(`LLM proxy on :${process.env.PORT ?? 8787}`));
