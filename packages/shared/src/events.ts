import { z } from 'zod';

export const JOB_EVENT_TYPES = [
  'job.created',
  'job.waiting',
  'job.started',
  'job.completed',
  'job.failed',
  'job.retrying',
  'job.cancelled',
  'job.stalled',
  'job.dead_lettered',
] as const;

export const WORKER_EVENT_TYPES = ['worker.online', 'worker.offline'] as const;
export const QUEUE_EVENT_TYPES = ['queue.paused', 'queue.resumed'] as const;

export const EVENT_TYPES = [
  ...JOB_EVENT_TYPES,
  ...WORKER_EVENT_TYPES,
  ...QUEUE_EVENT_TYPES,
] as const;

export type JobEventType = (typeof JOB_EVENT_TYPES)[number];
export type WorkerEventType = (typeof WORKER_EVENT_TYPES)[number];
export type QueueEventType = (typeof QUEUE_EVENT_TYPES)[number];
export type EventType = (typeof EVENT_TYPES)[number];

const jobEventData = z.object({
  jobId: z.string().uuid(),
  queueId: z.string().uuid(),
  applicationId: z.string().uuid(),
  name: z.string(),
  status: z.string(),
  attempt: z.number().int().nonnegative().optional(),
  maxAttempts: z.number().int().positive().optional(),
  workerId: z.string().uuid().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
  nextAttemptAt: z.string().datetime().optional(),
  reason: z.string().optional(),
});

const workerEventData = z.object({
  workerId: z.string().uuid(),
  name: z.string(),
  hostname: z.string(),
  reason: z.string().optional(),
});

const queueEventData = z.object({
  queueId: z.string().uuid(),
  applicationId: z.string().uuid(),
  name: z.string(),
});

function schemaFor(type: EventType): z.ZodTypeAny {
  if (type.startsWith('job.')) return jobEventData;
  if (type.startsWith('worker.')) return workerEventData;
  return queueEventData;
}

export type JobEventData = z.infer<typeof jobEventData>;
export type WorkerEventData = z.infer<typeof workerEventData>;
export type QueueEventData = z.infer<typeof queueEventData>;

export type EventData<T extends EventType> = T extends JobEventType
  ? JobEventData
  : T extends WorkerEventType
    ? WorkerEventData
    : QueueEventData;

/** Shape published on the Redis channel and pushed to WebSocket clients. */
export interface PublishedEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  organizationId: string | null;
  occurredAt: string;
  data: EventData<T>;
}

export function parseEventData<T extends EventType>(type: T, data: unknown): EventData<T> {
  return schemaFor(type).parse(data) as EventData<T>;
}

export function isEventType(value: string): value is EventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

export const EVENTS_CHANNEL = 'jobflow:events';
export const CANCEL_CHANNEL = 'jobflow:cancel';
/** `{ userId, organizationId }`: that user's live connections to the org must close. */
export const ACCESS_REVOKED_CHANNEL = 'jobflow:access-revoked';
