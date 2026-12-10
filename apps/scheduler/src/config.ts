import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  SCHEDULER_HTTP_PORT: z.coerce.number().int().min(0).default(9465),
  WORKER_OFFLINE_AFTER_MS: z.coerce.number().int().min(5_000).default(30_000),
  BROKER_CHECK_INTERVAL_MS: z.coerce.number().int().min(1_000).default(15_000),
  EVENT_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
  AUDIT_RETENTION_DAYS: z.coerce.number().int().min(1).default(365),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type SchedulerConfig = z.infer<typeof schema>;

export function loadSchedulerConfig(source: NodeJS.ProcessEnv = process.env): SchedulerConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid scheduler configuration:\n${problems}`);
  }
  return parsed.data;
}
