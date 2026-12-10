import type { Logger } from 'pino';

export interface JobContext<P = Record<string, unknown>> {
  id: string;
  name: string;
  queue: { id: string; name: string };
  organizationId: string;
  payload: P;
  /** 1 on the first run, incremented on every retry. */
  attempt: number;
  maxAttempts: number;
  /** Aborted when the job times out, is cancelled, or the worker is shutting down hard. */
  signal: AbortSignal;
  log: Logger;
}

export type JobHandler<P = Record<string, unknown>, R = unknown> = (
  ctx: JobContext<P>,
) => Promise<R> | R;

/**
 * Handlers keyed by job name, or by "queue:job-name" to bind a handler to one queue.
 * Handlers declare their own payload types, so the map has to accept any of them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type HandlerMap = Record<string, JobHandler<any>>;
