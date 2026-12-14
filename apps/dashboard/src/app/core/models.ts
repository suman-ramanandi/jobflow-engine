export type Role = 'OWNER' | 'ADMIN' | 'DEVELOPER' | 'VIEWER';
export type JobStatus =
  'WAITING' | 'DELAYED' | 'ACTIVE' | 'COMPLETED' | 'FAILED' | 'RETRYING' | 'CANCELLED' | 'STALLED';

export const JOB_STATUSES: JobStatus[] = [
  'WAITING',
  'DELAYED',
  'ACTIVE',
  'COMPLETED',
  'FAILED',
  'RETRYING',
  'CANCELLED',
  'STALLED',
];

export interface PageMeta {
  limit: number;
  nextCursor: string | null;
}

export interface Page<T> {
  data: T[];
  meta: PageMeta;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role?: Role;
  createdAt?: string;
}

export interface Me {
  user: { id: string; email: string; name: string; createdAt: string; lastLoginAt: string | null };
  organizationId: string;
  role: Role;
  organizations: (Organization & { role: Role })[];
}

export interface Session {
  accessToken: string;
  expiresIn: number;
  organizationId: string;
  role: Role;
}

export interface Application {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  createdAt: string;
  _count?: { queues: number; apiKeys?: number; schedules?: number };
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: { id: string; name: string } | null;
  key?: string;
}

export type BackoffType = 'FIXED' | 'EXPONENTIAL' | 'CUSTOM';

export interface QueueConfig {
  description: string | null;
  concurrency: number;
  rateLimitMax: number | null;
  rateLimitDurationMs: number | null;
  defaultMaxAttempts: number;
  backoffType: BackoffType;
  backoffDelayMs: number;
  backoffMaxDelayMs: number;
  backoffJitter: number;
  backoffCustomDelaysMs: number[];
  defaultTimeoutMs: number;
  completedRetentionDays: number;
  failedRetentionDays: number;
}

export interface QueueStats {
  counts: Record<JobStatus, number>;
  recent: { succeeded: number; failed: number; failureRate: number };
  oldestWaitingAt: string | null;
  workersOnline: number;
}

export interface Queue extends QueueConfig {
  id: string;
  applicationId: string;
  name: string;
  isPaused: boolean;
  createdAt: string;
  application?: { id: string; name: string; slug: string };
  stats?: QueueStats;
  status?: 'active' | 'paused';
  health?: 'healthy' | 'degraded' | 'failed';
  reasons?: string[];
  broker?: Record<string, number>;
}

export interface JobSummary {
  id: string;
  applicationId: string;
  queueId: string;
  scheduleId: string | null;
  replayOfId: string | null;
  name: string;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  timeoutMs: number;
  scheduledFor: string | null;
  errorMessage: string | null;
  workerId: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  cancelledAt: string | null;
  durationMs: number | null;
  deadLetteredAt: string | null;
  deadLetterReason: string | null;
  queue?: { name: string };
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
  errorStack: string | null;
}

export interface JobEventRecord {
  id: string;
  type: string;
  jobId: string | null;
  queueId: string | null;
  workerId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface JobDetail extends JobSummary {
  payload: unknown;
  result: unknown;
  errorStack: string | null;
  backoff: Record<string, unknown>;
  delayMs: number;
  idempotencyKey: string | null;
  queue: { name: string; id?: string };
  application: { id: string; name: string };
  executions: JobExecution[];
  events: JobEventRecord[];
}

export interface Worker {
  id: string;
  organizationId: string | null;
  /** Shared workers come back anonymised: no host, pid or other tenants' load. */
  shared: boolean;
  name: string;
  hostname: string | null;
  pid: number | null;
  version: string;
  status: 'ONLINE' | 'DRAINING' | 'OFFLINE';
  queueIds: string[];
  concurrency: number;
  activeJobs: number;
  processedCount: number | null;
  failedCount: number | null;
  cpuPercent: number | null;
  memoryRssMb: number | null;
  startedAt: string;
  lastHeartbeatAt: string;
  stoppedAt: string | null;
  utilization: number;
}

export interface WorkerDetail extends Worker {
  currentJobs: {
    id: string;
    name: string;
    queueId: string;
    startedAt: string;
    attempts: number;
    queue: { name: string };
  }[];
  recentExecutions: (JobExecution & { jobId: string; job: { name: string; queueId: string } })[];
}

export interface SeriesPoint {
  bucket: string;
  succeeded: number;
  failed: number;
  p95Ms: number | null;
  avgMs: number | null;
}

export interface DashboardMetrics {
  range: '1h' | '24h' | '7d';
  generatedAt: string;
  totals: {
    all: number;
    waiting: number;
    delayed: number;
    active: number;
    completed: number;
    failed: number;
    retrying: number;
    cancelled: number;
    stalled: number;
    deadLettered: number;
  };
  throughput: {
    perMinute: number;
    succeeded: number;
    failed: number;
    failureRate: number;
    series: SeriesPoint[];
  };
  latency: {
    execution: {
      avg: number | null;
      p50: number | null;
      p95: number | null;
      p99: number | null;
    } | null;
    wait: { avg: number | null; p95: number | null } | null;
  };
  queues: { count: number; health: { healthy: number; degraded: number; failed: number } };
  queueDistribution: { queueId: string; name: string; count: number }[];
  workers: {
    online: number;
    draining: number;
    utilization: number;
    items: {
      id: string;
      name: string;
      status: string;
      activeJobs: number;
      concurrency: number;
      cpuPercent: number | null;
      memoryRssMb: number | null;
    }[];
  };
  recentActivity: JobEventRecord[];
}

export interface LiveEvent {
  id: string;
  type: string;
  organizationId: string | null;
  occurredAt: string;
  data: {
    jobId?: string;
    queueId?: string;
    workerId?: string;
    name?: string;
    status?: string;
    error?: string;
  };
}

export interface Schedule {
  id: string;
  applicationId: string;
  queueId: string;
  name: string;
  jobName: string;
  payload: Record<string, unknown>;
  jobOptions: { priority?: number; attempts?: number; timeoutMs?: number };
  cronExpression: string | null;
  timezone: string;
  runAt: string | null;
  isPaused: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastJobId: string | null;
  createdAt: string;
  queue?: { id: string; name: string };
  _count?: { jobs: number };
}

export interface ScheduleRun {
  id: string;
  status: JobStatus;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
}

export interface Member {
  id: string;
  role: Role;
  createdAt: string;
  user: { id: string; email: string; name: string; lastLoginAt: string | null };
}

export interface Invitation {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
  invitedBy: { id: string; name: string; email: string };
  /** Only present in the response that created it. */
  link?: string;
  emailSent?: boolean;
}

export interface AuditEntry {
  id: string;
  actorType: 'USER' | 'API_KEY' | 'SYSTEM';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: string;
}
