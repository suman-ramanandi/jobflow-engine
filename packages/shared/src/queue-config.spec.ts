import type { Queue } from '@jobflow/db';
import { resolveJobSettings } from './queue-config';

const queue = {
  defaultMaxAttempts: 3,
  defaultTimeoutMs: 60_000,
  backoffType: 'EXPONENTIAL',
  backoffDelayMs: 1000,
  backoffMaxDelayMs: 300_000,
  backoffJitter: 0.2,
  backoffCustomDelaysMs: [],
} as unknown as Queue;

describe('resolveJobSettings', () => {
  const now = new Date('2026-06-01T12:00:00Z');

  it('falls back to queue defaults', () => {
    const settings = resolveJobSettings(queue, {}, now);
    expect(settings).toMatchObject({
      maxAttempts: 3,
      timeoutMs: 60_000,
      delayMs: 0,
      scheduledFor: null,
      priority: 0,
    });
    expect(settings.backoff).toEqual({
      type: 'exponential',
      delayMs: 1000,
      maxDelayMs: 300_000,
      jitter: 0.2,
      customDelaysMs: [],
    });
  });

  it('applies per-job overrides without clobbering unset backoff fields', () => {
    const settings = resolveJobSettings(
      queue,
      { attempts: 5, backoff: { type: 'fixed', delayMs: 300, maxDelayMs: undefined } },
      now,
    );
    expect(settings.maxAttempts).toBe(5);
    expect(settings.backoff).toMatchObject({ type: 'fixed', delayMs: 300, maxDelayMs: 300_000 });
  });

  it('turns runAt into a delay', () => {
    const settings = resolveJobSettings(queue, { runAt: new Date('2026-06-01T12:05:00Z') }, now);
    expect(settings.delayMs).toBe(300_000);
    expect(settings.scheduledFor?.toISOString()).toBe('2026-06-01T12:05:00.000Z');
  });

  it('treats a runAt in the past as run now', () => {
    const settings = resolveJobSettings(queue, { runAt: new Date('2026-06-01T11:00:00Z') }, now);
    expect(settings.delayMs).toBe(0);
    expect(settings.scheduledFor).toBeNull();
  });
});
