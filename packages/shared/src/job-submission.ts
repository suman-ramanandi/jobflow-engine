import { Prisma, type Job, type PrismaClient, type Queue as QueueRecord } from '@jobflow/db';
import type { BullQueueRegistry } from './bull';
import { recordEvent } from './outbox';
import { maxPayloadBytes, resolveJobSettings, type JobOverrides } from './queue-config';
import { sha256, stableStringify } from './stable-json';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export class IdempotencyConflictError extends Error {
  constructor(readonly key: string) {
    super(`Idempotency key "${key}" was already used with a different request`);
  }
}

export class PayloadTooLargeError extends Error {
  constructor(
    readonly size: number,
    readonly limit: number,
  ) {
    super(`Job payload is ${size} bytes; the limit is ${limit}`);
  }
}

export interface SubmitJobInput {
  queue: QueueRecord;
  name: string;
  payload: Prisma.InputJsonValue;
  options?: JobOverrides;
  idempotencyKey?: string;
  scheduleId?: string;
  replayOfId?: string;
}

export interface SubmitJobResult {
  job: Job;
  created: boolean;
}

/**
 * Persist a job and hand it to BullMQ.
 *
 * The row is committed first, then enqueued. If the enqueue fails (Redis down, process
 * killed in between) the job stays with enqueuedAt = null and the scheduler's
 * reconciler picks it up. BullMQ dedupes on our job id, so a double enqueue is harmless.
 */
export async function submitJob(
  prisma: PrismaClient,
  registry: BullQueueRegistry,
  input: SubmitJobInput,
): Promise<SubmitJobResult> {
  const size = Buffer.byteLength(JSON.stringify(input.payload));
  const limit = maxPayloadBytes();
  if (size > limit) throw new PayloadTooLargeError(size, limit);

  const settings = resolveJobSettings(input.queue, input.options);
  const requestHash = sha256(
    stableStringify({
      queueId: input.queue.id,
      name: input.name,
      payload: input.payload,
      options: input.options ?? {},
    }),
  );

  let result: SubmitJobResult;
  try {
    result = await prisma.$transaction(async (tx) => {
      if (input.idempotencyKey) {
        const existing = await findIdempotentJob(tx, input, requestHash);
        if (existing) return { job: existing, created: false };
      }

      const job = await tx.job.create({
        data: {
          organizationId: input.queue.organizationId,
          applicationId: input.queue.applicationId,
          queueId: input.queue.id,
          scheduleId: input.scheduleId,
          replayOfId: input.replayOfId,
          name: input.name,
          payload: input.payload,
          status: settings.delayMs > 0 ? 'DELAYED' : 'WAITING',
          priority: settings.priority,
          maxAttempts: settings.maxAttempts,
          timeoutMs: settings.timeoutMs,
          backoff: settings.backoff as unknown as Prisma.InputJsonObject,
          delayMs: settings.delayMs,
          scheduledFor: settings.scheduledFor,
          idempotencyKey: input.idempotencyKey,
        },
      });

      if (input.idempotencyKey) {
        await tx.idempotencyRecord.create({
          data: {
            organizationId: job.organizationId,
            applicationId: job.applicationId,
            key: input.idempotencyKey,
            requestHash,
            jobId: job.id,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          },
        });
      }

      await recordEvent(tx, {
        type: 'job.created',
        organizationId: job.organizationId,
        jobId: job.id,
        queueId: job.queueId,
        data: eventData(job),
      });
      await recordWaiting(tx, job);
      return { job, created: true };
    });
  } catch (err) {
    // Two requests with the same key raced; the loser returns the winner's job.
    if (input.idempotencyKey && isUniqueViolation(err)) {
      const existing = await findIdempotentJob(prisma, input, requestHash);
      if (existing) return { job: existing, created: false };
    }
    throw err;
  }

  // A repeated request for a job whose first enqueue failed gets another try here.
  return { job: await enqueueJob(prisma, registry, result.job), created: result.created };
}

export async function enqueueJob(
  prisma: PrismaClient,
  registry: BullQueueRegistry,
  job: Job,
): Promise<Job> {
  if (job.enqueuedAt) return job;
  try {
    await registry.enqueue(job);
  } catch {
    return job;
  }
  return prisma.job.update({ where: { id: job.id }, data: { enqueuedAt: new Date() } });
}

/**
 * Written in the transaction that makes the job WAITING. Recording it after the enqueue
 * instead raced the worker: a fast claim made the job ACTIVE first and the event was lost.
 */
export async function recordWaiting(tx: Prisma.TransactionClient, job: Job): Promise<void> {
  if (job.status !== 'WAITING') return;
  await recordEvent(tx, {
    type: 'job.waiting',
    organizationId: job.organizationId,
    jobId: job.id,
    queueId: job.queueId,
    data: eventData(job),
  });
}

async function findIdempotentJob(
  db: Pick<PrismaClient, 'idempotencyRecord' | 'job'>,
  input: SubmitJobInput,
  requestHash: string,
): Promise<Job | null> {
  const key = input.idempotencyKey as string;
  const record = await db.idempotencyRecord.findUnique({
    where: { applicationId_key: { applicationId: input.queue.applicationId, key } },
  });
  if (!record) return null;

  if (record.expiresAt <= new Date()) {
    await db.idempotencyRecord.deleteMany({ where: { id: record.id } });
    return null;
  }
  if (record.requestHash !== requestHash) throw new IdempotencyConflictError(key);

  const job = await db.job.findUnique({ where: { id: record.jobId } });
  // The job was deleted since; the key is free again rather than stuck on a missing job.
  if (!job) await db.idempotencyRecord.deleteMany({ where: { id: record.id } });
  return job;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

export function eventData(job: Job) {
  return {
    jobId: job.id,
    queueId: job.queueId,
    applicationId: job.applicationId,
    name: job.name,
    status: job.status,
    attempt: job.attempts,
    maxAttempts: job.maxAttempts,
  };
}
