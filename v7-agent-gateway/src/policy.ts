import type { Effect, Preview, Target, Verdict } from './types.js';

// A write the agent may propose in production touches at most this many rows; more is a migration, not a task
export const MAX_ROWS = 100;

const allow = (why: string): Verdict => ({ decision: 'allow', why });
const ask = (why: string): Verdict => ({ decision: 'ask', why });
const deny = (why: string): Verdict => ({ decision: 'deny', why });

// The whole policy. It only sees what the gateway looked up and measured: the effect of the call,
// the environment of the resource and the size of the change. The agent's reason never gets here.
export function decide(effect: Effect, target: Target, preview?: Preview): Verdict {
  if (effect === 'read') return allow('read-only');
  if (target.env !== 'production') return allow(`${target.env} is disposable`);
  if (effect === 'destructive') return deny(`destructive in production (${target.resource}): a person does this, not an agent`);
  const rows = preview?.rows ?? Infinity;
  if (rows > MAX_ROWS) return deny(`touches ${Number.isFinite(rows) ? rows : 'an unknown number of'} rows in production (limit ${MAX_ROWS})`);
  return ask(`a write in production (${target.resource}): a person approves the exact change`);
}
