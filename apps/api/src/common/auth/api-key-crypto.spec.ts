import { generateApiKey, parseApiKey, secretMatches } from './api-key-crypto';

describe('api key crypto', () => {
  it('round-trips a generated key', () => {
    const { key, prefix, hash } = generateApiKey();
    const parsed = parseApiKey(key);
    expect(parsed?.prefix).toBe(prefix);
    expect(secretMatches(parsed!.secret, hash)).toBe(true);
  });

  it('never stores the secret itself', () => {
    const { key, hash } = generateApiKey();
    expect(key).not.toContain(hash);
    expect(hash).not.toContain(parseApiKey(key)!.secret);
  });

  it('rejects a tampered secret', () => {
    const { key, hash } = generateApiKey();
    const { secret } = parseApiKey(key)!;
    const tampered = (secret[0] === 'A' ? 'B' : 'A') + secret.slice(1);
    expect(secretMatches(tampered, hash)).toBe(false);
  });

  it('rejects malformed keys', () => {
    expect(parseApiKey('jf_short_abc')).toBeNull();
    expect(parseApiKey('Bearer something')).toBeNull();
  });
});
