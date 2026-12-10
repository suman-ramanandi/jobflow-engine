import { DelayedError, type Job as BullJob, UnrecoverableError } from 'bullmq';
import { Prisma, type Job, type JobStatus, type PrismaClient } from '@jobflow/db';
import {
  computeBackoffDelay,
  contextFromCarrier,
  eventData,
  inSpan,
  SpanKind,
  recordEvent,
  type BackoffPolicy,
  type BullJobData,
} from '@jobflow/shared';
import type { Span } from '@opentelemetry/api';
import type { Logger } from 'pino';
import { setTimeout as sleep } from 'node:timers/promises';
import { isPermanent, JobCancelledError, JobTimeoutError, UnknownJobError } from './errors';
import type { WorkerMetrics } from './metrics';
import type { HandlerMap, JobHandler } from './types';

const CLAIMABLE: JobStatus[] = ['WAITING', 'DELAYED', 'RETRYING', 'STALLED', 'ACTIVE'];
const MAX_STACK = 8_000;
const MAX_RESULT_BYTES = 64 * 1024;
const DB_UNAVAILABLE_DELAY_MS = 5_000;
/** How long to keep retrying the write of a finished job's outcome while Postgres is down. */
const DEFAULT_OUTCOME_RETRY_MS = 120_000;

/** Carries the delay we computed (with jitter) through to BullMQ's backoff strategy. */
export class RetryableJobError extends Error {
  constructor(
    override readonly cause: unknown,
    readonly retryDelayMs: number,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'RetryableJobError';
  }
}

export interface ProcessorDeps {
  prisma: PrismaClient;
  handlers: HandlerMap;
  workerId: string;
  log: Logger;
  metrics: WorkerMetrics;
  random?: () => number;
  outcomeRetryMs?: number;
}

interface Claimed {
  job: Job;
  executionId: string;
  attempt: number;
}

export class JobProcessor {
  /** Abort controllers for jobs running in this process, used for cancel and timeout. */
  readonly running = new Map<string, AbortController>();
  processed = 0;
  failed = 0;

  constructor(private readonly deps: ProcessorDeps) {}

  /**
   * One delivery of a job. The span continues the trace of whoever submitted it (API
   * request or schedule tick), carried in the BullMQ job data.
   */
  process(
    bullJob: BullJob<BullJobData>,
    token: string | undefined,
    queueName: string,
  ): Promise<unknown> {
    return inSpan(`process ${bullJob.name}`, (span) => this.run(bullJob, token, queueName, span), {
      kind: SpanKind.CONSUMER,
      parent: contextFromCarrier(bullJob.data.trace),
      attributes: {
        'messaging.system': 'bullmq',
        'messaging.destination.name': queueName,
        'messaging.message.id': bullJob.id,
        'jobflow.job.id': bullJob.id,
        'jobflow.job.name': bullJob.name,
        'jobflow.organization.id': bullJob.data.organizationId,
      },
      // Moving a job back to delayed is flow control, not a failure.
      expected: (err) => err instanceof DelayedError,
    });
  }

  private async run(
    bullJob: BullJob<BullJobData>,
    token: string | undefined,
    queueName: string,
    span: Span,
  ): Promise<unknown> {
    const jobId = bullJob.id as string;
    const offset = bullJob.data.attemptOffset ?? 0;
    const attempt = bullJob.attemptsMade + 1 + offset;
    const log = this.deps.log.child({ jobId, queue: queueName, attempt });
    span.setAttribute('jobflow.job.attempt', attempt);

    let claimed: Claimed | null;
    try {
      claimed = await this.claim(
        jobId,
        attempt,
        bullJob.attemptsStarted ? bullJob.attemptsStarted + offset : attempt,
      );
    } catch (err) {
      if (!isDatabaseUnavailable(err)) throw err;
      // Without Postgres we can't record anything. Put the job back without spending an attempt.
      log.warn({ err }, 'Database unavailable while claiming job; delaying');
      await bullJob.moveToDelayed(Date.now() + DB_UNAVAILABLE_DELAY_MS, token);
      throw new DelayedError();
    }

    if (!claimed) {
      log.info('Job was cancelled or removed before it started; skipping');
      return { skipped: true };
    }

    const { job } = claimed;
    const handler = this.resolve(job.name, queueName);
    const controller = new AbortController();
    this.running.set(jobId, controller);
    this.deps.metrics.active.inc();
    const started = performance.now();

    let result: unknown;
    try {
      if (!handler) throw new UnknownJobError(job.name, queueName);
      result = await inSpan(`handler ${job.name}`, () =>
        runWithTimeout(
          handler,
          {
            id: job.id,
            name: job.name,
            queue: { id: job.queueId, name: queueName },
            organizationId: job.organizationId,
            payload: job.payload as Record<string, unknown>,
            attempt,
            maxAttempts: job.maxAttempts,
            signal: controller.signal,
            log,
          },
          controller,
          job.timeoutMs,
        ),
      );
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      if (controller.signal.reason instanceof JobCancelledError) {
        await this.withDbRetry(() => this.markCancelled(claimed, durationMs), log).catch(
          () => undefined,
        );
        this.observe(queueName, 'cancelled', durationMs);
        log.info('Job cancelled while running');
        return { cancelled: true };
      }
      if (err instanceof DelayedError) throw err;
      throw await this.fail(claimed, err, durationMs, queueName, log);
    } finally {
      this.release(jobId);
    }

    // The handler succeeded. Recording that is kept apart from the handler's own errors:
    // a database outage here must not be booked as a failed attempt of the job.
    const durationMs = Math.round(performance.now() - started);
    let recorded: boolean;
    try {
      recorded = await this.withDbRetry(
        () => this.complete(claimed, result, durationMs),
        log,
        this.outcomeRetryMs,
      );
    } catch (err) {
      // BullMQ will run the job again (at-least-once), and the scheduler's broker repair
      // fixes the row if this was the last attempt.
      log.error({ err }, 'Job succeeded but the result could not be recorded');
      throw new Error('Job succeeded but its result could not be recorded in Postgres');
    }
    if (!recorded) {
      span.setAttribute('jobflow.job.superseded', true);
      log.warn('Another worker owns this job now; discarding this late result');
      return { superseded: true };
    }
    this.observe(queueName, 'completed', durationMs);
    this.processed++;
    log.info({ durationMs }, 'Job completed');
    return { ok: true };
  }

  private get outcomeRetryMs(): number {
    return this.deps.outcomeRetryMs ?? DEFAULT_OUTCOME_RETRY_MS;
  }

  private release(jobId: string): void {
    if (this.running.delete(jobId)) this.deps.metrics.active.dec();
  }

  cancel(jobId: string): boolean {
    const controller = this.running.get(jobId);
    if (!controller) return false;
    controller.abort(new JobCancelledError());
    return true;
  }

  /** BullMQ noticed a job whose worker stopped renewing its lock (crash, freeze, network split). */
  async onStalled(jobId: string): Promise<void> {
    await this.deps.prisma.$transaction(async (tx) => {
      const { count } = await tx.job.updateMany({
        where: { id: jobId, status: 'ACTIVE' },
        data: { status: 'STALLED' },
      });
      if (count === 0) return;
      await tx.jobExecution.updateMany({
        where: { jobId, status: 'RUNNING' },
        data: { status: 'STALLED', finishedAt: new Date(), errorMessage: 'Worker lock expired' },
      });
      const job = await tx.job.findUniqueOrThrow({ where: { id: jobId } });
      await recordEvent(tx, {
        type: 'job.stalled',
        organizationId: job.organizationId,
        jobId,
        queueId: job.queueId,
        data: { ...eventData(job), reason: 'lock_expired' },
      });
    });
  }

  /**
   * Failures BullMQ decides on its own, without our processor running: mainly a job
   * that stalled more times than maxStalledCount. Make Postgres agree.
   */
  async onBrokerFailure(jobId: string, error: Error): Promise<void> {
    if (error instanceof RetryableJobError || error instanceof UnrecoverableError) return;
    if (!/stalled more than allowable limit/i.test(error.message)) return;

    await this.deps.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.job.updateMany({
        where: { id: jobId, status: { in: ['ACTIVE', 'STALLED'] } },
        data: {
          status: 'FAILED',
          failedAt: now,
          errorMessage: error.message,
          deadLetteredAt: now,
          deadLetterReason: 'stalled_too_often',
        },
      });
      if (count === 0) return;
      const job = await tx.job.findUniqueOrThrow({ where: { id: jobId } });
      for (const type of ['job.failed', 'job.dead_lettered'] as const) {
        await recordEvent(tx, {
          type,
          organizationId: job.organizationId,
          jobId,
          queueId: job.queueId,
          data: { ...eventData(job), error: error.message, reason: 'stalled_too_often' },
        });
      }
    });
  }

  private resolve(name: string, queueName: string): JobHandler | undefined {
    return this.deps.handlers[`${queueName}:${name}`] ?? this.deps.handlers[name];
  }

  private async claim(
    jobId: string,
    attempt: number,
    executionAttempt: number,
  ): Promise<Claimed | null> {
    return this.deps.prisma.$transaction(async (tx) => {
      // The status guard makes the claim lose cleanly against a concurrent cancel.
      const { count } = await tx.job.updateMany({
        where: { id: jobId, status: { in: CLAIMABLE } },
        data: {
          status: 'ACTIVE',
          attempts: attempt,
          startedAt: new Date(),
          workerId: this.deps.workerId,
        },
      });
      if (count === 0) return null;

      // A RUNNING execution left behind means the previous worker died mid-job.
      await tx.jobExecution.updateMany({
        where: { jobId, status: 'RUNNING' },
        data: {
          status: 'STALLED',
          finishedAt: new Date(),
          errorMessage: 'Worker stopped before finishing',
        },
      });

      const job = await tx.job.findUniqueOrThrow({ where: { id: jobId } });
      const execution = await tx.jobExecution.create({
        data: {
          jobId,
          organizationId: job.organizationId,
          attempt: executionAttempt,
          workerId: this.deps.workerId,
          status: 'RUNNING',
          startedAt: job.startedAt ?? new Date(),
        },
      });
      await recordEvent(tx, {
        type: 'job.started',
        organizationId: job.organizationId,
        jobId,
        queueId: job.queueId,
        workerId: this.deps.workerId,
        data: { ...eventData(job), workerId: this.deps.workerId },
      });
      return { job, executionId: execution.id, attempt };
    });
  }

  /**
   * Only the claim that is still current may record an outcome. If this worker froze,
   * lost its lock and another worker took the job over, the row's workerId/startedAt
   * no longer match and this late result is dropped instead of overwriting the newer run.
   */
  private ownsClaim({ job }: Claimed): Prisma.JobWhereInput {
    return { id: job.id, status: 'ACTIVE', workerId: this.deps.workerId, startedAt: job.startedAt };
  }

  private async complete(claimed: Claimed, result: unknown, durationMs: number): Promise<boolean> {
    const { job, executionId } = claimed;
    const now = new Date();
    return this.deps.prisma.$transaction(async (tx) => {
      await tx.jobExecution.updateMany({
        where: { id: executionId, status: 'RUNNING' },
        data: { status: 'SUCCEEDED', finishedAt: now, durationMs },
      });
      const { count } = await tx.job.updateMany({
        where: this.ownsClaim(claimed),
        data: {
          status: 'COMPLETED',
          completedAt: now,
          durationMs,
          result: toJsonResult(result),
          errorMessage: null,
          errorStack: null,
        },
      });
      if (count === 0) return false;
      await recordEvent(tx, {
        type: 'job.completed',
        organizationId: job.organizationId,
        jobId: job.id,
        queueId: job.queueId,
        workerId: this.deps.workerId,
        data: {
          ...eventData({ ...job, status: 'COMPLETED' }),
          durationMs,
          workerId: this.deps.workerId,
        },
      });
      return true;
    });
  }

  private async markCancelled({ executionId }: Claimed, durationMs: number): Promise<void> {
    await this.deps.prisma.jobExecution.updateMany({
      where: { id: executionId, status: 'RUNNING' },
      data: { status: 'CANCELLED', finishedAt: new Date(), durationMs },
    });
  }

  /** Record the failure and return the error BullMQ should see. */
  private async fail(
    claimed: Claimed,
    err: unknown,
    durationMs: number,
    queueName: string,
    log: Logger,
  ): Promise<Error> {
    const { job, attempt } = claimed;
    const permanent = isPermanent(err);
    const exhausted = attempt >= job.maxAttempts;
    const final = permanent || exhausted;
    const timedOut = err instanceof JobTimeoutError;
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack?.slice(0, MAX_STACK) : undefined;
    const delayMs = final
      ? 0
      : computeBackoffDelay(job.backoff as unknown as BackoffPolicy, attempt, this.deps.random);
    const reason = permanent
      ? err instanceof UnknownJobError
        ? 'unknown_job'
        : 'permanent_error'
      : 'max_attempts_exceeded';

    try {
      await this.withDbRetry(
        () =>
          this.deps.prisma.$transaction(async (tx) => {
            const now = new Date();
            await tx.jobExecution.updateMany({
              where: { id: claimed.executionId, status: 'RUNNING' },
              data: {
                status: timedOut ? 'TIMED_OUT' : 'FAILED',
                finishedAt: now,
                durationMs,
                errorMessage: message.slice(0, 2000),
                errorStack: stack,
              },
            });
            const { count } = await tx.job.updateMany({
              where: this.ownsClaim(claimed),
              data: final
                ? {
                    status: 'FAILED',
                    failedAt: now,
                    durationMs,
                    errorMessage: message.slice(0, 2000),
                    errorStack: stack,
                    deadLetteredAt: now,
                    deadLetterReason: reason,
                  }
                : { status: 'RETRYING', errorMessage: message.slice(0, 2000), errorStack: stack },
            });
            if (count === 0) {
              log.warn("Another worker owns this job now; discarding this attempt's failure");
              return;
            }

            const base = {
              ...eventData(job),
              workerId: this.deps.workerId,
              durationMs,
              error: message.slice(0, 500),
            };
            const scope = {
              organizationId: job.organizationId,
              jobId: job.id,
              queueId: job.queueId,
              workerId: this.deps.workerId,
            };
            if (final) {
              await recordEvent(tx, {
                ...scope,
                type: 'job.failed',
                data: { ...base, status: 'FAILED', reason },
              });
              await recordEvent(tx, {
                ...scope,
                type: 'job.dead_lettered',
                data: { ...base, status: 'FAILED', reason },
              });
            } else {
              await recordEvent(tx, {
                ...scope,
                type: 'job.retrying',
                data: {
                  ...base,
                  status: 'RETRYING',
                  nextAttemptAt: new Date(now.getTime() + delayMs).toISOString(),
                },
              });
            }
          }),
        log,
        this.outcomeRetryMs,
      );
    } catch (dbErr) {
      // BullMQ still has the authoritative retry state; the next claim repairs Postgres.
      log.error({ err: dbErr }, 'Could not record job failure');
    }

    this.failed++;
    this.observe(queueName, final ? 'failed' : 'retried', durationMs);
    log.warn(
      { err, final, delayMs, timedOut },
      final ? 'Job failed permanently' : 'Job failed; will retry',
    );

    if (permanent) return new UnrecoverableError(message);
    if (exhausted) return err instanceof Error ? err : new Error(message);
    return new RetryableJobError(err, delayMs);
  }

  private observe(queue: string, outcome: string, durationMs: number): void {
    this.deps.metrics.jobs.inc({ queue, outcome });
    this.deps.metrics.duration.observe({ queue, outcome }, durationMs / 1000);
  }

  /**
   * The handler already ran, so losing its outcome to a brief database blip would
   * mean running it again. Retry the write a few times before giving up.
   */
  private async withDbRetry<T>(fn: () => Promise<T>, log: Logger, budgetMs = 15_000): Promise<T> {
    const deadline = Date.now() + budgetMs;
    let delay = 250;
    for (let attempt = 1; ; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isDatabaseUnavailable(err) || Date.now() + delay > deadline) throw err;
        log.warn({ err, attempt }, 'Database write failed; retrying');
        await sleep(delay);
        delay = Math.min(delay * 2, 8_000);
      }
    }
  }
}

async function runWithTimeout(
  handler: JobHandler,
  ctx: Parameters<JobHandler>[0],
  controller: AbortController,
  timeoutMs: number,
): Promise<unknown> {
  const timer = setTimeout(() => controller.abort(new JobTimeoutError(timeoutMs)), timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
      once: true,
    });
  });
  try {
    // A handler that ignores the signal keeps running in the background after a
    // timeout; JavaScript can't kill it. The attempt is still recorded as timed out.
    return await Promise.race([Promise.resolve().then(() => handler(ctx)), aborted]);
  } finally {
    clearTimeout(timer);
  }
}

function toJsonResult(result: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (result === undefined || result === null) return Prisma.DbNull;
  try {
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json) > MAX_RESULT_BYTES) {
      return {
        truncated: true,
        note: `Result larger than ${MAX_RESULT_BYTES} bytes was not stored`,
      };
    }
    return JSON.parse(json) as Prisma.InputJsonValue;
  } catch {
    return { truncated: true, note: 'Result was not JSON-serialisable' };
  }
}

export function isDatabaseUnavailable(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P1001: can't reach server, P1017: server closed connection, P2024: pool timeout
    return ['P1001', 'P1002', 'P1008', 'P1017', 'P2024'].includes(err.code);
  }
  if (
    err instanceof Prisma.PrismaClientUnknownRequestError ||
    err instanceof Prisma.PrismaClientRustPanicError
  ) {
    return true;
  }
  return false;
}
