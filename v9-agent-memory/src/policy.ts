import type { Rule } from './types.js';

// What this agent may remember, for whom, and for how long. Anything else is refused.
// Keep the list short: every kind is data you will have to find, explain and delete later.
export const policy: Record<string, Rule> = {
  preference: { scope: 'user', ttlDays: 365 }, // "prefers email", "writes in Spanish"
  contact: { scope: 'user', ttlDays: 180 }, // delivery address, phone
  episode: { scope: 'user', ttlDays: 30 }, // "asked about order 471 on Tuesday"
  tenant_fact: { scope: 'tenant', ttlDays: 730 }, // "refunds within 30 days": every user of this tenant
};

const SECRET_PATTERNS = [
  /\b(cvv|cvc|password|passcode|pin)\b\s*[:=]?\s*\S+/i,
  /\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|nn_live_[A-Za-z0-9_-]{16,})\b/, // API keys
  /\b\d{3}-\d{2}-\d{4}\b/, // US SSN
];

// Card numbers: 13–19 digits (spaces or dashes allowed) that pass the Luhn check
function hasCardNumber(text: string): boolean {
  for (const m of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = m[0].replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

// A second line of defense after the kind check: a pattern list misses things, so log refusals and review them
export const looksSecret = (text: string) => hasCardNumber(text) || SECRET_PATTERNS.some((p) => p.test(text));
