/**
 * Throw from a handler when retrying can't help: bad input, a resource that will
 * never exist, a business rule that rejects the job. The job goes straight to the
 * dead letter queue without using its remaining attempts.
 */
export class PermanentJobError extends Error {
  override readonly name = 'PermanentJobError';
}

export class JobTimeoutError extends Error {
  override readonly name = 'JobTimeoutError';

  constructor(readonly timeoutMs: number) {
    super(`Job exceeded its ${timeoutMs}ms timeout`);
  }
}

export class JobCancelledError extends Error {
  override readonly name = 'JobCancelledError';

  constructor() {
    super('Job was cancelled');
  }
}

export class UnknownJobError extends PermanentJobError {
  constructor(name: string, queue: string) {
    super(`No handler registered for job "${name}" on queue "${queue}"`);
  }
}

export function isPermanent(err: unknown): boolean {
  return (
    err instanceof PermanentJobError || (err instanceof Error && err.name === 'PermanentJobError')
  );
}
