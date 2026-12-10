import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import type { Job as JobRecord } from '@jobflow/db';
import { LIMITS } from './queue-config';

export const BULL_PREFIX = 'jobflow';
export const SCHEDULES_QUEUE = 'schedules';
export const MAINTENANCE_QUEUE = 'maintenance';
export const BACKOFF_STRATEGY = 'jobflow';

/** What we keep in Redis. The payload stays in Postgres; workers load it when they claim. */
export interface BullJobData {
  organizationId: string;
  queueId: string;
}

export function bullQueueName(queueId: string): string {
  return `q.${queueId}`;
}

/**
 * JobFlow priorities run 0..100 with higher meaning sooner. BullMQ treats lower
 * numbers as higher priority and processes un-prioritised jobs ahead of
 * prioritised ones, so every job gets an explicit BullMQ priority.
 */
export function toBullPriority(priority: number): number {
  return LIMITS.maxPriority + 1 - priority;
}

export function bullJobOptions(job: JobRecord): JobsOptions {
  return {
    jobId: job.id,
    priority: toBullPriority(job.priority),
    delay: job.scheduledFor ? Math.max(0, job.scheduledFor.getTime() - Date.now()) : 0,
    attempts: job.maxAttempts,
    backoff: { type: BACKOFF_STRATEGY },
    // Postgres is the system of record, so Redis only needs finished jobs briefly.
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600, count: 5000 },
  };
}

/** Lazily created, cached BullMQ Queue handles keyed by JobFlow queue id. */
export class BullQueueRegistry {
  private readonly queues = new Map<string, Queue<BullJobData>>();

  constructor(private readonly connection: ConnectionOptions) {}

  get(queueId: string): Queue<BullJobData> {
    let queue = this.queues.get(queueId);
    if (!queue) {
      queue = new Queue<BullJobData>(bullQueueName(queueId), {
        connection: this.connection,
        prefix: BULL_PREFIX,
      });
      this.queues.set(queueId, queue);
    }
    return queue;
  }

  async enqueue(job: JobRecord): Promise<void> {
    await this.get(job.queueId).add(
      job.name,
      { organizationId: job.organizationId, queueId: job.queueId },
      bullJobOptions(job),
    );
  }

  async drop(queueId: string): Promise<void> {
    const queue = this.get(queueId);
    await queue.obliterate({ force: true });
    await queue.close();
    this.queues.delete(queueId);
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.queues.clear();
  }
}
