export { loadWorkerConfig, type WorkerConfig } from './config';
export { PermanentJobError, JobTimeoutError, JobCancelledError } from './errors';
export { JobFlowWorker, type JobFlowWorkerOptions } from './runtime';
export type { HandlerMap, JobContext, JobHandler } from './types';

import { flushTraces } from '@jobflow/shared';
import { loadWorkerConfig } from './config';
import { JobFlowWorker } from './runtime';
import type { HandlerMap } from './types';

/**
 * Start a worker for the given handlers, configured from the environment, with
 * SIGTERM/SIGINT wired to a graceful shutdown.
 */
export async function runWorker(handlers: HandlerMap): Promise<JobFlowWorker> {
  const worker = new JobFlowWorker({ config: loadWorkerConfig(), handlers });
  const shutdown = (signal: string) => {
    worker
      .stop(signal)
      .then(flushTraces)
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => worker.log.error({ err }, 'Unhandled rejection'));
  await worker.start();
  return worker;
}
