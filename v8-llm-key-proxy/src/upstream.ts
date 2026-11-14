import { estimateInputTokens } from './prices.js';
import type { ChatRequest, ChatResponse, Upstream } from './types.js';

// Any OpenAI-compatible chat endpoint. The provider key is read here and nowhere else.
export function httpUpstream(url = process.env.UPSTREAM_URL, apiKey = process.env.PROVIDER_API_KEY): Upstream {
  if (!url || !apiKey) throw new Error('Missing UPSTREAM_URL or PROVIDER_API_KEY in .env');
  return {
    async chat(req: ChatRequest): Promise<ChatResponse> {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(req),
        signal: AbortSignal.timeout(60_000),
      });
      const body: any = await res.json();
      if (!res.ok) throw new Error(`${res.status} ${body?.error?.message ?? ''}`.trim());
      return { body, usage: { inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 } };
    },
  };
}

// For the tests and the demo: bills the prompt as sent and up to `outputTokens` of answer
export function fakeUpstream(outputTokens = 300): Upstream & { calls: ChatRequest[] } {
  const calls: ChatRequest[] = [];
  return {
    calls,
    async chat(req) {
      calls.push(req);
      return {
        body: { choices: [{ message: { role: 'assistant', content: 'ok' } }] },
        usage: { inputTokens: estimateInputTokens(req.messages), outputTokens: Math.min(outputTokens, req.max_tokens ?? outputTokens) },
      };
    },
  };
}
