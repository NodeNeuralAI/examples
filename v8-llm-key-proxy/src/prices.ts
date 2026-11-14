import type { Message, Usage } from './types.js';

// USD per million tokens. Illustrative numbers: copy your provider's price page here.
export const PRICES: Record<string, { input: number; output: number }> = {
  'small-model': { input: 0.25, output: 1.25 },
  'large-model': { input: 5, output: 25 },
};

// Conservative on purpose: ~3 characters per token overestimates for English, so the reservation is never too small
export const estimateInputTokens = (messages: Message[]) =>
  Math.ceil(messages.reduce((n, m) => n + m.content.length + 8, 0) / 3);

export function costUsd(model: string, usage: Usage) {
  const p = PRICES[model];
  if (!p) throw new Error(`no price for ${model}`);
  return (usage.inputTokens * p.input + usage.outputTokens * p.output) / 1e6;
}

// The most this call can cost: the whole prompt plus every output token it is allowed
export const worstCaseUsd = (model: string, messages: Message[], maxOutputTokens: number) =>
  costUsd(model, { inputTokens: estimateInputTokens(messages), outputTokens: maxOutputTokens });
