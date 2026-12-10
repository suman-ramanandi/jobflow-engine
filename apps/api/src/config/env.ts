import { z } from 'zod';

// Empty strings from a copied .env mean "not set".
const optionalUrl = z.preprocess((v) => (v === '' ? undefined : v), z.string().url().optional());
const duration = z.string().regex(/^\d+[smhd]$/, 'expected a duration like 15m or 1h');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  CORS_ORIGINS: z
    .string()
    .default('http://localhost:4200')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL: duration.default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(14),
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  // Number of reverse proxies in front of the API ("true" means one). Gets client IPs
  // right for rate limiting and audit logs.
  TRUST_PROXY: z
    .string()
    .regex(/^(true|false|\d*)$/, 'expected true, false or a number of proxy hops')
    .default('')
    .transform((v) => (v === 'true' ? 1 : Number(v === 'false' ? 0 : v))),
  // Where the dashboard is reachable; invitation links point here. Defaults to the
  // first CORS origin.
  PUBLIC_URL: optionalUrl,
  // Invitations are emailed when set (smtp://user:pass@host:port); otherwise the admin
  // gets the link to pass on themselves.
  SMTP_URL: optionalUrl,
  MAIL_FROM: z.string().default('JobFlow <no-reply@jobflow.local>'),
  INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
