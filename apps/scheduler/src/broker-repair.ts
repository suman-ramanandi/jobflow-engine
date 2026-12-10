import type { Job, JobStatus, PrismaClient } from '@jobflow/db';
import {
  BULL_PREFIX,
  enqueueJob,
  eventData,
  inSpan,
  recordEvent,
  type BullQueueRegistry,
  type Redis,
} from '@jobflow/shared';
import type { Logger } from 'pino';

const EPOCH_KEY = `${BULL_PREFIX}:broker-epoch`;
const REPAIR_LOCK_KEY = `${BULL_PREFIX}:broker-repair`;
const REPAIR_LOCK_MS = 10 * 60_000;
const BATCH = 500;
/** How long past its timeout an ACTIVE row may sit before we ask BullMQ about it. */
const ACTIVE_GRACE_MS = 5 * 60_000;

const UNFINISHED: JobStatus[] = ['WAITING', 'DELAYED', 'RETRYING', 'ACTIVE', 'STALLED'];
const STILL_IN_FLIGHT = new Set([
  'active',
  'waiting',
  'delayed',
  'prioritized',
  'waiting-children',
]);

export interface BrokerRepairHooks {
  /** Puts back what lives only in Redis apart from jobs: maintenance and schedule job schedulers. */
  restoreSchedulers(): Promise<void>;
}

/**
 * Postgres is the system of record and Redis is treated as rebuildable. A key that only
 * this class writes tells us whether Redis still holds the data we put there; when it is
 * gone (FLUSHALL, failover to an empty replica, a new instance without persistence) we
 * rebuild queue settings, schedulers and every unfinished job from Postgres.
 */
export class BrokerRepair {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly registry: BullQueueRegistry,
    private readonly redis: Redis,
    private readonly hooks: BrokerRepairHooks,
    private readonly log: Logger,
  ) {}

  /** Cheap enough to call every few seconds: one GET unless a repair is needed. */
  async check(): Promise<boolean> {
    if (await this.redis.exists(EPOCH_KEY)) return false;

    const token = `${process.pid}:${Date.now()}`;
    const locked = await this.redis.set(REPAIR_LOCK_KEY, token, 'PX', REPAIR_LOCK_MS, 'NX');
    if (!locked) return false;
    try {
      this.log.warn('Redis has no broker epoch; rebuilding queue state from Postgres');
      const restored = await inSpan('broker repair', () => this.repair());
      await this.redis.set(EPOCH_KEY, new Date().toISOString());
      this.log.warn(restored, 'Broker state rebuilt');
      return true;
    } finally {
      if ((await this.redis.get(REPAIR_LOCK_KEY)) === token) await this.redis.del(REPAIR_LOCK_KEY);
    }
  }

  async repair(): Promise<{ queues: number; jobs: number }> {
    await this.hooks.restoreSchedulers();

    const queues = await this.prisma.queue.findMany();
    for (const queue of queues) await this.registry.applyQueueState(queue);

    let jobs = 0;
    let cursor: string | undefined;
    for (;;) {
      const batch = await this.prisma.job.findMany({
        where: { status: { in: UNFINISHED }, ...(cursor && { id: { gt: cursor } }) },
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      for (const job of batch) {
        if ((await this.brokerState(job)) === 'unknown' && (await this.reenqueue(job))) jobs++;
      }
      if (batch.length < BATCH) break;
      cursor = batch[batch.length - 1].id;
    }
    return { queues: queues.length, jobs };
  }

  /**
   * ACTIVE rows that outlived their timeout. Usually BullMQ still has the job and will
   * retry or stall it; if it doesn't, the worker's outcome never reached Postgres
   * (it was down for longer than the worker kept retrying) and nothing else will fix it.
   */
  async sweepAbandoned(): Promise<number> {
    const candidates = await this.prisma.job.findMany({
      where: {
        status: { in: ['ACTIVE', 'STALLED'] },
        startedAt: { lt: new Date(Date.now() - ACTIVE_GRACE_MS) },
      },
      orderBy: { startedAt: 'asc' },
      take: 200,
    });
    let fixed = 0;
    for (const job of candidates) {
      if (job.startedAt!.getTime() + job.timeoutMs + ACTIVE_GRACE_MS > Date.now()) continue;
      const state = await this.brokerState(job);
      if (STILL_IN_FLIGHT.has(state)) continue;
      const ok = state === 'unknown' ? await this.reenqueue(job) : await this.deadLetter(job);
      if (ok) fixed++;
    }
    return fixed;
  }

  private brokerState(job: Job): Promise<string> {
    return this.registry.get(job.queueId).getJobState(job.id);
  }

  private async reenqueue(job: Job): Promise<boolean> {
    const { count } = await this.prisma.job.updateMany({
      where: { id: job.id, status: job.status },
      data: { enqueuedAt: null },
    });
    if (count === 0) return false;
    const result = await enqueueJob(this.prisma, this.registry, { ...job, enqueuedAt: null });
    return result.enqueuedAt !== null;
  }

  private async deadLetter(job: Job): Promise<boolean> {
    const reason = 'outcome_not_recorded';
    const message = 'The worker finished this job but its outcome never reached the database';
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { count } = await tx.job.updateMany({
        where: { id: job.id, status: job.status, startedAt: job.startedAt },
        data: {
          status: 'FAILED',
          failedAt: now,
          errorMessage: message,
          deadLetteredAt: now,
          deadLetterReason: reason,
        },
      });
      if (count === 0) return false;
      await tx.jobExecution.updateMany({
        where: { jobId: job.id, status: 'RUNNING' },
        data: { status: 'FAILED', finishedAt: now, errorMessage: message },
      });
      for (const type of ['job.failed', 'job.dead_lettered'] as const) {
        await recordEvent(tx, {
          type,
          organizationId: job.organizationId,
          jobId: job.id,
          queueId: job.queueId,
          data: { ...eventData({ ...job, status: 'FAILED' }), error: message, reason },
        });
      }
      return true;
    });
  }
}
