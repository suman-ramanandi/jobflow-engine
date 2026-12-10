import { Queue, type ConnectionOptions } from 'bullmq';
import { parseExpression } from 'cron-parser';
import type { Schedule } from '@jobflow/db';
import { BULL_PREFIX, SCHEDULES_QUEUE } from './bull';

export interface ScheduleTick {
  scheduleId: string;
  /** For one-time schedules: the runAt the tick was created for, so stale ticks can be ignored. */
  runAt?: string;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidCron(expression: string, tz = 'UTC'): boolean {
  try {
    parseExpression(expression, { tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Next fire time for a cron expression evaluated in the schedule's own timezone.
 * cron-parser handles DST: a wall-clock time skipped by a spring-forward transition
 * does not fire that day, and a time repeated in the fall-back hour fires once.
 */
export function nextCronRun(expression: string, tz: string, after = new Date()): Date {
  return parseExpression(expression, { tz, currentDate: after }).next().toDate();
}

export function nextRunFor(
  schedule: Pick<Schedule, 'cronExpression' | 'timezone' | 'runAt' | 'isPaused'>,
  after = new Date(),
): Date | null {
  if (schedule.isPaused) return null;
  if (schedule.cronExpression)
    return nextCronRun(schedule.cronExpression, schedule.timezone, after);
  if (schedule.runAt && schedule.runAt > after) return schedule.runAt;
  return null;
}

export class ScheduleSync {
  readonly queue: Queue<ScheduleTick>;

  constructor(connection: ConnectionOptions) {
    this.queue = new Queue<ScheduleTick>(SCHEDULES_QUEUE, { connection, prefix: BULL_PREFIX });
  }

  /**
   * Make Redis reflect the schedule row. BullMQ job schedulers are keyed by id, so
   * concurrent upserts from several API or scheduler instances converge on one
   * scheduler instead of creating duplicates.
   */
  async apply(schedule: Schedule): Promise<void> {
    if (schedule.isPaused) {
      await this.remove(schedule.id);
      return;
    }

    if (schedule.cronExpression) {
      await this.queue.upsertJobScheduler(
        schedule.id,
        { pattern: schedule.cronExpression, tz: schedule.timezone },
        {
          name: 'tick',
          data: { scheduleId: schedule.id },
          opts: { removeOnComplete: 100, removeOnFail: 100 },
        },
      );
      return;
    }

    await this.queue.removeJobScheduler(schedule.id);
    if (schedule.runAt && schedule.runAt.getTime() > Date.now() - 60_000) {
      const runAt = schedule.runAt.toISOString();
      await this.queue.add(
        'tick',
        { scheduleId: schedule.id, runAt },
        {
          jobId: `once-${schedule.id}-${schedule.runAt.getTime()}`,
          delay: Math.max(0, schedule.runAt.getTime() - Date.now()),
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
    }
  }

  async remove(scheduleId: string): Promise<void> {
    await this.queue.removeJobScheduler(scheduleId);
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
