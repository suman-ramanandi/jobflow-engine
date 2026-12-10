import { PermanentJobError, type HandlerMap } from '@jobflow/worker';

export interface BenchPayload {
  workMs: number;
  fail?: boolean;
}

/**
 * Load this into the workers under test (JOBFLOW_HANDLER_MODULES) so they can run
 * benchmark jobs. The "work" is a timer, so results measure JobFlow's overhead and
 * scheduling, not CPU-bound handler code.
 */
export const handlers: HandlerMap = {
  'bench.work': async ({ payload, signal }) => {
    const { workMs, fail } = payload as unknown as BenchPayload;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, workMs);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    });
    if (fail) throw new PermanentJobError('Benchmark failure (requested)');
    return { ok: true };
  },
};
