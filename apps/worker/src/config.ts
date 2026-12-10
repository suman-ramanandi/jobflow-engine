import { hostname } from 'node:os';
import { z } from 'zod';

const list = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  WORKER_NAME: z.string().optional(),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(1000).default(10),
  WORKER_QUEUES: list,
  WORKER_ORGANIZATION_ID: z.string().uuid().optional(),
  WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
  WORKER_LOCK_DURATION_MS: z.coerce.number().int().min(5_000).default(30_000),
  WORKER_MAX_STALLED_COUNT: z.coerce.number().int().min(0).default(2),
  WORKER_STALLED_INTERVAL_MS: z.coerce.number().int().min(1_000).default(30_000),
  WORKER_HEARTBEAT_MS: z.coerce.number().int().min(1_000).default(5_000),
  WORKER_QUEUE_REFRESH_MS: z.coerce.number().int().min(1_000).default(10_000),
  WORKER_HTTP_PORT: z.coerce.number().int().min(0).default(9464),
  JOBFLOW_HANDLER_MODULES: list,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type WorkerConfig = z.infer<typeof schema> & { name: string };

export function loadWorkerConfig(source: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid worker configuration:\n${problems}`);
  }
  return { ...parsed.data, name: parsed.data.WORKER_NAME || `${hostname()}-${process.pid}` };
}
