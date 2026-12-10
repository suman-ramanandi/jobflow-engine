import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const KEY_PATTERN = /^jf_([a-f0-9]{12})_([A-Za-z0-9_-]{43})$/;

export interface GeneratedApiKey {
  key: string;
  prefix: string;
  hash: string;
}

/**
 * Keys look like jf_<prefix>_<secret>. The prefix is stored in plain text so the key
 * can be found with an indexed lookup; only a hash of the secret is stored. The secret
 * has 256 bits of entropy, so a fast hash is fine here: there is nothing to brute-force
 * the way there is with a human-chosen password.
 */
export function generateApiKey(): GeneratedApiKey {
  const prefix = randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  return { key: `jf_${prefix}_${secret}`, prefix, hash: hashSecret(secret) };
}

export function parseApiKey(raw: string): { prefix: string; secret: string } | null {
  const match = KEY_PATTERN.exec(raw);
  return match ? { prefix: match[1], secret: match[2] } : null;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function secretMatches(secret: string, storedHash: string): boolean {
  const a = Buffer.from(hashSecret(secret), 'hex');
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function looksLikeApiKey(token: string): boolean {
  return token.startsWith('jf_');
}
