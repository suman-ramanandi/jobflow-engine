import type { PrismaClient } from '@jobflow/db';
import {
  enqueueJob,
  recordEvent,
  type BullQueueRegistry,
  type ScheduleSync,
} from '@jobflow/shared';
import type { Queue } from 'bullmq';
import type { Logger } from 'pino';
import type { BrokerRepair } from './broker-repair';
import type { SchedulerConfig } from './config';

const DAY_MS = 86_400_000;
const DELETE_BATCH = 2_000;

export const MAINTENANCE_TASKS = {
  'sweep-workers': 15_000,
  'reconcile-enqueue': 30_000,
  'sync-schedules': 60_000,
  'sweep-abandoned': 60_000,
  retention: 3_600_000,
} as const;

export type MaintenanceTask = keyof typeof MAINTENANCE_TASKS;

/**
 * Every scheduler instance upserts the same scheduler ids, so running several is safe:
 * BullMQ keeps one scheduler per id and hands each tick to exactly one worker.
 */
export async function upsertMaintenanceSchedulers(queue: Queue): Promise<void> {
  for (const [task, every] of Object.entries(MAINTENANCE_TASKS)) {
    await queue.upsertJobScheduler(
      task,
      { every },
      { name: task, opts: { removeOnComplete: 50, removeOnFail: 50 } },
    );
  }
}

export class Maintenance {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly registry: BullQueueRegistry,
    private readonly scheduleSync: ScheduleSync,
    private readonly config: SchedulerConfig,
    private readonly log: Logger,
    private readonly brokerRepair?: BrokerRepair,
  ) {}

  run(task: MaintenanceTask): Promise<unknown> {
    switch (task) {
      case 'sweep-workers':
        return this.sweepWorkers();
      case 'reconcile-enqueue':
        return this.reconcileEnqueue();
      case 'sync-schedules':
        return this.syncSchedules();
      case 'sweep-abandoned':
        return this.brokerRepair?.sweepAbandoned() ?? Promise.resolve(0);
      case 'retention':
        return this.applyRetention();
    }
  }

  /** Workers that crashed never deregister; their heartbeat just stops. */
  async sweepWorkers(): Promise<number> {
    const cutoff = new Date(Date.now() - this.config.WORKER_OFFLINE_AFTER_MS);
    const silent = await this.prisma.worker.findMany({
      where: { status: { in: ['ONLINE', 'DRAINING'] }, lastHeartbeatAt: { lt: cutoff } },
    });

    for (const worker of silent) {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.worker.updateMany({
          where: { id: worker.id, lastHeartbeatAt: { lt: cutoff }, status: { not: 'OFFLINE' } },
          data: { status: 'OFFLINE', activeJobs: 0, stoppedAt: new Date() },
        });
        if (count === 0) return;
        await recordEvent(tx, {
          type: 'worker.offline',
          organizationId: worker.organizationId,
          workerId: worker.id,
          data: {
            workerId: worker.id,
            name: worker.name,
            hostname: worker.hostname,
            reason: 'heartbeat_timeout',
          },
        });
      });
      this.log.warn(
        { workerId: worker.id, name: worker.name },
        'Worker missed heartbeats; marked offline',
      );
    }
    return silent.length;
  }

  /** Jobs committed to Postgres whose enqueue to Redis never happened (crash or Redis outage). */
  async reconcileEnqueue(): Promise<number> {
    const stuck = await this.prisma.job.findMany({
      where: {
        enqueuedAt: null,
        status: { in: ['WAITING', 'DELAYED'] },
        createdAt: { lt: new Date(Date.now() - 10_000) },
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    let enqueued = 0;
    for (const job of stuck) {
      const result = await enqueueJob(this.prisma, this.registry, job);
      if (result.enqueuedAt) enqueued++;
    }
    if (stuck.length)
      this.log.info({ found: stuck.length, enqueued }, 'Reconciled unenqueued jobs');
    return enqueued;
  }

  /** Re-applies every schedule to Redis and drops job schedulers whose schedule is gone. */
  async syncSchedules(): Promise<number> {
    const schedules = await this.prisma.schedule.findMany();
    for (const schedule of schedules) await this.scheduleSync.apply(schedule);

    const known = new Set(schedules.map((s) => s.id));
    const schedulers = await this.scheduleSync.queue.getJobSchedulers(0, -1);
    for (const scheduler of schedulers) {
      if (scheduler.key && !known.has(scheduler.key)) await this.scheduleSync.remove(scheduler.key);
    }
    return schedules.length;
  }

  async applyRetention(): Promise<Record<string, number>> {
    const now = Date.now();
    const removed: Record<string, number> = { jobs: 0 };

    const queues = await this.prisma.queue.findMany({
      select: { id: true, completedRetentionDays: true, failedRetentionDays: true },
    });
    for (const queue of queues) {
      removed.jobs += await this.deleteInBatches(
        (ids) => this.prisma.job.deleteMany({ where: { id: { in: ids } } }),
        () =>
          this.prisma.job.findMany({
            where: {
              queueId: queue.id,
              OR: [
                {
                  status: 'COMPLETED',
                  completedAt: { lt: new Date(now - queue.completedRetentionDays * DAY_MS) },
                },
                {
                  status: 'FAILED',
                  failedAt: { lt: new Date(now - queue.failedRetentionDays * DAY_MS) },
                },
                {
                  status: 'CANCELLED',
                  cancelledAt: { lt: new Date(now - queue.failedRetentionDays * DAY_MS) },
                },
              ],
            },
            select: { id: true },
            take: DELETE_BATCH,
          }),
      );
    }

    const monthAgo = new Date(now - 30 * DAY_MS);
    const [events, outbox, idempotency, tokens, workers, audit, invitations] = await Promise.all([
      this.prisma.jobEvent.deleteMany({
        where: { createdAt: { lt: new Date(now - this.config.EVENT_RETENTION_DAYS * DAY_MS) } },
      }),
      this.prisma.outboxEvent.deleteMany({
        where: { publishedAt: { lt: new Date(now - DAY_MS) } },
      }),
      this.prisma.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }),
      this.prisma.refreshToken.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: new Date(now) } },
            { revokedAt: { lt: new Date(now - 7 * DAY_MS) } },
          ],
        },
      }),
      this.prisma.worker.deleteMany({
        where: { status: 'OFFLINE', lastHeartbeatAt: { lt: new Date(now - 7 * DAY_MS) } },
      }),
      this.prisma.auditLog.deleteMany({
        where: { createdAt: { lt: new Date(now - this.config.AUDIT_RETENTION_DAYS * DAY_MS) } },
      }),
      // The audit log keeps the history; the rows themselves are only needed while usable.
      this.prisma.invitation.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: monthAgo } },
            { acceptedAt: { lt: monthAgo } },
            { revokedAt: { lt: monthAgo } },
          ],
        },
      }),
    ]);
    Object.assign(removed, {
      events: events.count,
      outbox: outbox.count,
      idempotency: idempotency.count,
      refreshTokens: tokens.count,
      workers: workers.count,
      auditLogs: audit.count,
      invitations: invitations.count,
    });
    this.log.info({ removed }, 'Retention pass finished');
    return removed;
  }

  /** Small batches keep each DELETE short so it doesn't hold locks that block workers. */
  private async deleteInBatches(
    remove: (ids: string[]) => Promise<{ count: number }>,
    next: () => Promise<{ id: string }[]>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const batch = await next();
      if (batch.length === 0) return total;
      total += (await remove(batch.map((r) => r.id))).count;
      if (batch.length < DELETE_BATCH) return total;
    }
  }
}
