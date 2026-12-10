import type { BackoffType, Queue as QueueRecord } from '@jobflow/db';
import type { BackoffKind, BackoffPolicy } from './backoff';

export const LIMITS = {
  maxAttempts: 50,
  maxTimeoutMs: 6 * 60 * 60 * 1000,
  maxDelayMs: 365 * 24 * 60 * 60 * 1000,
  maxPriority: 100,
  maxConcurrency: 1000,
} as const;

export function maxPayloadBytes(): number {
  const configured = Number(process.env.JOBFLOW_MAX_PAYLOAD_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 256 * 1024;
}

const backoffKinds: Record<BackoffType, BackoffKind> = {
  FIXED: 'fixed',
  EXPONENTIAL: 'exponential',
  CUSTOM: 'custom',
};

export function toBackoffType(kind: BackoffKind): BackoffType {
  return kind.toUpperCase() as BackoffType;
}

export function queueBackoffPolicy(queue: QueueRecord): BackoffPolicy {
  return {
    type: backoffKinds[queue.backoffType],
    delayMs: queue.backoffDelayMs,
    maxDelayMs: queue.backoffMaxDelayMs,
    jitter: queue.backoffJitter,
    customDelaysMs: queue.backoffCustomDelaysMs,
  };
}

export interface JobOverrides {
  priority?: number;
  attempts?: number;
  timeoutMs?: number;
  delayMs?: number;
  runAt?: Date;
  backoff?: Partial<BackoffPolicy>;
}

export interface ResolvedJobSettings {
  priority: number;
  maxAttempts: number;
  timeoutMs: number;
  delayMs: number;
  scheduledFor: Date | null;
  backoff: BackoffPolicy;
}

export function resolveJobSettings(
  queue: QueueRecord,
  overrides: JobOverrides = {},
  now = new Date(),
): ResolvedJobSettings {
  let delayMs = overrides.delayMs ?? 0;
  if (overrides.runAt) {
    delayMs = Math.max(0, overrides.runAt.getTime() - now.getTime());
  }

  return {
    priority: overrides.priority ?? 0,
    maxAttempts: overrides.attempts ?? queue.defaultMaxAttempts,
    timeoutMs: overrides.timeoutMs ?? queue.defaultTimeoutMs,
    delayMs,
    scheduledFor: delayMs > 0 ? new Date(now.getTime() + delayMs) : null,
    backoff: { ...queueBackoffPolicy(queue), ...definedOnly(overrides.backoff ?? {}) },
  };
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
