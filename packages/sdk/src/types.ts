export type JobStatus =
  | 'WAITING'
  | 'DELAYED'
  | 'ACTIVE'
  | 'COMPLETED'
  | 'FAILED'
  | 'RETRYING'
  | 'CANCELLED'
  | 'STALLED';

export type BackoffType = 'fixed' | 'exponential' | 'custom';

export interface BackoffOptions {
  type?: BackoffType;
  delayMs?: number;
  maxDelayMs?: number;
  /** 0-1: random spread applied to each delay. */
  jitter?: number;
  customDelaysMs?: number[];
}

export interface JobOptions {
  /** Total attempts including the first run. */
  attempts?: number;
  backoff?: BackoffType | BackoffOptions;
  /** 0-100, higher runs sooner. */
  priority?: number;
  timeoutMs?: number;
  delayMs?: number;
  runAt?: Date | string;
}

export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

/** Map of job name to payload type, for typed clients. */
export type JobMap = Record<string, object>;

export interface CreateJobInput<N extends string = string, P extends object = JsonObject> {
  /** Queue name (with an API key) or pass queueId instead. */
  queue?: string;
  queueId?: string;
  /** Required with `queue` when authenticating with a user token. */
  applicationId?: string;
  name: N;
  payload: P;
  options?: JobOptions;
  /**
   * Requests with the same key return the original job instead of creating a new one.
   * When omitted the client generates one per call so its own retries are safe.
   */
  idempotencyKey?: string;
}

export interface Job<P extends object = JsonObject> {
  id: string;
  organizationId: string;
  applicationId: string;
  queueId: string;
  scheduleId: string | null;
  replayOfId: string | null;
  name: string;
  payload: P;
  result: JsonValue | null;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  timeoutMs: number;
  scheduledFor: string | null;
  errorMessage: string | null;
  errorStack: string | null;
  workerId: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
  durationMs: number | null;
  deadLetteredAt: string | null;
  deadLetterReason: string | null;
}

export interface JobExecution {
  id: string;
  attempt: number;
  workerId: string | null;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'TIMED_OUT' | 'STALLED' | 'CANCELLED';
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
}

export interface JobEvent {
  id: string;
  type: string;
  payload: JsonObject;
  createdAt: string;
}

export interface JobDetails<P extends object = JsonObject> extends Job<P> {
  queue: { id: string; name: string };
  executions: JobExecution[];
  events: JobEvent[];
}

export interface Page<T> {
  data: T[];
  meta: { limit: number; nextCursor: string | null };
}

export interface ListJobsQuery {
  status?: JobStatus | JobStatus[];
  queueId?: string;
  name?: string;
  search?: string;
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
}

export interface QueueConfig {
  description?: string;
  concurrency?: number;
  rateLimitMax?: number | null;
  rateLimitDurationMs?: number | null;
  defaultMaxAttempts?: number;
  backoffType?: 'FIXED' | 'EXPONENTIAL' | 'CUSTOM';
  backoffDelayMs?: number;
  backoffMaxDelayMs?: number;
  backoffJitter?: number;
  backoffCustomDelaysMs?: number[];
  defaultTimeoutMs?: number;
  completedRetentionDays?: number;
  failedRetentionDays?: number;
}

export interface Queue extends Required<Omit<QueueConfig, 'description'>> {
  id: string;
  applicationId: string;
  name: string;
  description: string | null;
  isPaused: boolean;
  createdAt: string;
  updatedAt: string;
  status?: 'active' | 'paused';
  health?: 'healthy' | 'degraded' | 'failed';
}

export interface CreateScheduleInput {
  queueId: string;
  name: string;
  jobName: string;
  payload?: JsonObject;
  cronExpression?: string;
  runAt?: Date | string;
  timezone?: string;
  jobOptions?: { priority?: number; attempts?: number; timeoutMs?: number };
}

export interface Schedule {
  id: string;
  queueId: string;
  name: string;
  jobName: string;
  payload: JsonObject;
  cronExpression: string | null;
  runAt: string | null;
  timezone: string;
  isPaused: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastJobId: string | null;
}
