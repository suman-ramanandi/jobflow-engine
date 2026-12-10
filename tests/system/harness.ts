import type { INestApplication } from '@nestjs/common';
import { JobFlowWorker, loadWorkerConfig, type HandlerMap } from '@jobflow/worker';
import pino from 'pino';
import { createApp } from '../../apps/api/src/bootstrap';

export {
  auth,
  createTenant,
  eventually,
  joinAs,
  register,
  type Tenant,
} from '../../apps/api/test/helpers';

export interface RunningApi {
  app: INestApplication;
  baseUrl: string;
  http: ReturnType<INestApplication['getHttpServer']>;
  close(): Promise<void>;
}

export async function startApi(): Promise<RunningApi> {
  const app = await createApp({ logger: false });
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address() as { port: number };
  return {
    app,
    http: app.getHttpServer(),
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => app.close(),
  };
}

export async function startWorker(
  handlers: HandlerMap,
  overrides: Record<string, string> = {},
): Promise<JobFlowWorker> {
  const config = loadWorkerConfig({
    ...process.env,
    WORKER_HTTP_PORT: '0',
    WORKER_QUEUE_REFRESH_MS: '1000',
    WORKER_HEARTBEAT_MS: '1000',
    WORKER_SHUTDOWN_TIMEOUT_MS: '5000',
    ...overrides,
  });
  const worker = new JobFlowWorker({
    config,
    handlers,
    logger: pino({ level: process.env.TEST_WORKER_LOG ?? 'silent' }),
  });
  await worker.start();
  return worker;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
