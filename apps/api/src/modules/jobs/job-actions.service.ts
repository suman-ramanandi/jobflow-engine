import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Job, JobStatus, Prisma } from '@jobflow/db';
import {
  BullQueueRegistry,
  CANCEL_CHANNEL,
  enqueueJob,
  eventData,
  recordEvent,
  recordWaiting,
  submitJob,
  toBullPriority,
  type Redis,
} from '@jobflow/shared';
import { AuditService } from '../../common/audit/audit.service';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { PrismaService } from '../../infra/prisma.service';
import { REDIS } from '../../infra/redis.module';

const CANCELLABLE: JobStatus[] = ['WAITING', 'DELAYED', 'RETRYING', 'STALLED', 'ACTIVE'];
const RETRYABLE: JobStatus[] = ['FAILED', 'CANCELLED'];
const FINISHED: JobStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

@Injectable()
export class JobActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: BullQueueRegistry,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Give a failed or cancelled job a fresh set of attempts, keeping its id and history. */
  async retry(principal: Principal, id: string): Promise<Job> {
    const job = await this.find(principal, id);
    if (!RETRYABLE.includes(job.status)) {
      throw new ConflictException(
        `Only failed or cancelled jobs can be retried (job is ${job.status})`,
      );
    }
    return this.resetAndEnqueue(principal, job, 'job.retried');
  }

  async retryMany(principal: Principal, where: Prisma.JobWhereInput, limit: number) {
    const jobs = await this.prisma.job.findMany({
      where: { ...tenantScope(principal), ...where, status: 'FAILED' },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    let retried = 0;
    for (const job of jobs) {
      try {
        await this.resetAndEnqueue(principal, job, 'job.bulk_retried');
        retried++;
      } catch (err) {
        // Another request already retried it; skip rather than fail the batch.
        if (!(err instanceof ConflictException)) throw err;
      }
    }
    return { retried, requested: jobs.length };
  }

  async cancel(principal: Principal, id: string): Promise<Job> {
    const job = await this.find(principal, id);
    if (!CANCELLABLE.includes(job.status)) {
      throw new ConflictException(`Job is already ${job.status.toLowerCase()}`);
    }

    const cancelled = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.job.updateMany({
        where: { id, status: { in: CANCELLABLE } },
        data: { status: 'CANCELLED', cancelledAt: new Date() },
      });
      if (count === 0) throw new ConflictException('Job finished before it could be cancelled');

      const updated = await tx.job.findUniqueOrThrow({ where: { id } });
      await recordEvent(tx, {
        type: 'job.cancelled',
        organizationId: updated.organizationId,
        jobId: id,
        queueId: updated.queueId,
        data: eventData(updated),
      });
      await this.audit.record(
        principal,
        { action: 'job.cancelled', resourceType: 'job', resourceId: id },
        tx,
      );
      return updated;
    });

    // Waiting and delayed jobs can be pulled out of Redis. An active job is locked by its
    // worker, so we signal the worker instead; it aborts the handler's AbortSignal.
    const removed = await this.removeFromBroker(job);
    if (!removed || job.status === 'ACTIVE') {
      await this.redis.publish(CANCEL_CHANNEL, JSON.stringify({ jobId: id }));
    }
    return cancelled;
  }

  /** Run the same work again as a brand new job that points back at the original. */
  async replay(principal: Principal, id: string): Promise<Job> {
    const job = await this.find(principal, id);
    if (!FINISHED.includes(job.status)) {
      throw new ConflictException('Only finished jobs can be replayed');
    }
    const queue = await this.prisma.queue.findUniqueOrThrow({ where: { id: job.queueId } });
    const { job: replay } = await submitJob(this.prisma, this.registry, {
      queue,
      name: job.name,
      payload: job.payload as Prisma.InputJsonValue,
      replayOfId: job.id,
      options: { priority: job.priority, attempts: job.maxAttempts, timeoutMs: job.timeoutMs },
    });
    await this.audit.record(principal, {
      action: 'job.replayed',
      resourceType: 'job',
      resourceId: id,
      metadata: { replayJobId: replay.id },
    });
    return replay;
  }

  async remove(principal: Principal, id: string): Promise<void> {
    const job = await this.find(principal, id);
    if (job.status === 'ACTIVE') throw new ConflictException('Cancel the job before removing it');

    await this.removeFromBroker(job);
    await this.prisma.$transaction(async (tx) => {
      await tx.job.delete({ where: { id } });
      await this.audit.record(
        principal,
        {
          action: 'job.removed',
          resourceType: 'job',
          resourceId: id,
          metadata: { name: job.name },
        },
        tx,
      );
    });
  }

  async changePriority(principal: Principal, id: string, priority: number): Promise<Job> {
    const job = await this.find(principal, id);
    if (job.status !== 'WAITING' && job.status !== 'DELAYED') {
      throw new ConflictException('Priority can only change while the job is waiting or delayed');
    }

    const bullJob = await this.registry.get(job.queueId).getJob(id);
    await bullJob?.changePriority({ priority: toBullPriority(priority) });
    const updated = await this.prisma.job.update({ where: { id }, data: { priority } });
    await this.audit.record(principal, {
      action: 'job.priority_changed',
      resourceType: 'job',
      resourceId: id,
      metadata: { from: job.priority, to: priority },
    });
    return updated;
  }

  private async resetAndEnqueue(principal: Principal, job: Job, action: string): Promise<Job> {
    // The old BullMQ job has to go before its id can be reused: BullMQ silently ignores an
    // add whose id already exists. A job cancelled mid-run stays locked until its worker stops.
    if (!(await this.removeFromBroker(job))) {
      throw new ConflictException('The job is still stopping on its worker; retry in a moment');
    }
    const reset = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.job.updateMany({
        where: { id: job.id, status: { in: RETRYABLE } },
        data: {
          status: 'WAITING',
          attempts: 0,
          errorMessage: null,
          errorStack: null,
          deadLetteredAt: null,
          deadLetterReason: null,
          failedAt: null,
          cancelledAt: null,
          completedAt: null,
          startedAt: null,
          durationMs: null,
          scheduledFor: null,
          enqueuedAt: null,
        },
      });
      if (count === 0) throw new ConflictException('Job is no longer in a retryable state');
      await this.audit.record(principal, { action, resourceType: 'job', resourceId: job.id }, tx);
      const reset = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
      await recordWaiting(tx, reset);
      return reset;
    });

    return enqueueJob(this.prisma, this.registry, reset);
  }

  private async removeFromBroker(job: Job): Promise<boolean> {
    try {
      const bullJob = await this.registry.get(job.queueId).getJob(job.id);
      if (!bullJob) return true;
      await bullJob.remove();
      return true;
    } catch {
      // Locked by a worker (active). The caller decides what to do about that.
      return false;
    }
  }

  private async find(principal: Principal, id: string): Promise<Job> {
    const job = await this.prisma.job.findFirst({ where: { ...tenantScope(principal), id } });
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }
}
