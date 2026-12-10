import { loadEnv } from './env';

const base = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
};

describe('loadEnv', () => {
  it('treats empty mail settings from a copied .env as unset', () => {
    const env = loadEnv({ ...base, SMTP_URL: '', PUBLIC_URL: '' });
    expect(env.SMTP_URL).toBeUndefined();
    expect(env.PUBLIC_URL).toBeUndefined();
  });

  it('rejects short JWT secrets and malformed URLs', () => {
    expect(() => loadEnv({ ...base, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadEnv({ ...base, SMTP_URL: 'not a url' })).toThrow(/SMTP_URL/);
  });
});
