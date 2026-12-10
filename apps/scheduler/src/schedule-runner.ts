import type { Job as BullJob } from 'bullmq';
import type { Prisma, PrismaClient } from '@jobflow/db';
import {
  IdempotencyConflictError,
  nextRunFor,
  submitJob,
  type BullQueueRegistry,
  type JobOverrides,
  type ScheduleTick,
} from '@jobflow/shared';
import type { Logger } from 'pino';

export type TickOutcome = 'fired' | 'duplicate' | 'skipped' | 'stale';

/**
 * Turns a schedule tick into a real job. BullMQ already ensures one scheduler instance
 * handles each tick, and the idempotency key (schedule id + tick id) is a second guard:
 * even if the same tick were processed twice, only one job row could be created.
 */
export class ScheduleRunner {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly registry: BullQueueRegistry,
    private readonly log: Logger,
  ) {}

  async fire(tick: BullJob<ScheduleTick>): Promise<TickOutcome> {
    const { scheduleId, runAt } = tick.data;
    const schedule = await this.prisma.schedule.findUnique({
      where: { id: scheduleId },
      include: { queue: true },
    });

    if (!schedule || schedule.isPaused) return 'skipped';
    // One-time ticks carry the runAt they were created for; an edited schedule makes them stale.
    if (runAt ? schedule.runAt?.toISOString() !== runAt : !schedule.cronExpression) return 'stale';

    const now = new Date();
    let jobId: string;
    let created: boolean;
    try {
      const result = await submitJob(this.prisma, this.registry, {
        queue: schedule.queue,
        name: schedule.jobName,
        payload: schedule.payload as Prisma.InputJsonValue,
        options: schedule.jobOptions as JobOverrides,
        idempotencyKey: `schedule:${schedule.id}:${tick.id}`,
        scheduleId: schedule.id,
      });
      jobId = result.job.id;
      created = result.created;
    } catch (err) {
      // The schedule's payload changed between two deliveries of the same tick.
      if (err instanceof IdempotencyConflictError) return 'duplicate';
      throw err;
    }

    await this.prisma.schedule.update({
      where: { id: schedule.id },
      data: {
        lastRunAt: now,
        lastJobId: jobId,
        nextRunAt: nextRunFor(schedule, now),
      },
    });
    this.log.info(
      { scheduleId, jobId, created },
      created ? 'Schedule fired' : 'Duplicate schedule tick ignored',
    );
    return created ? 'fired' : 'duplicate';
  }
}
