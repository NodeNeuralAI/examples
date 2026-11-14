import { createHash, randomBytes } from 'node:crypto';

export const hashKey = (secret: string) => createHash('sha256').update(secret).digest('hex');

// "nn_live_" makes the key easy to find with secret scanners (GitHub push protection, gitleaks)
export function newSecret() {
  const secret = `nn_live_${randomBytes(24).toString('base64url')}`;
  return { secret, hash: hashKey(secret) };
}
