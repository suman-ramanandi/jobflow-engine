import { computeBackoffDelay, type BackoffPolicy } from './backoff';

const policy = (overrides: Partial<BackoffPolicy> = {}): BackoffPolicy => ({
  type: 'exponential',
  delayMs: 1000,
  maxDelayMs: 60_000,
  jitter: 0,
  customDelaysMs: [],
  ...overrides,
});

describe('computeBackoffDelay', () => {
  it('doubles the delay for each failed attempt', () => {
    expect([1, 2, 3, 4].map((n) => computeBackoffDelay(policy(), n))).toEqual([
      1000, 2000, 4000, 8000,
    ]);
  });

  it('caps exponential growth at maxDelayMs', () => {
    expect(computeBackoffDelay(policy(), 20)).toBe(60_000);
    expect(computeBackoffDelay(policy(), 500)).toBe(60_000);
  });

  it('uses the same delay for fixed backoff', () => {
    const fixed = policy({ type: 'fixed', delayMs: 2500 });
    expect(computeBackoffDelay(fixed, 1)).toBe(2500);
    expect(computeBackoffDelay(fixed, 7)).toBe(2500);
  });

  it('walks the custom schedule and repeats the last entry', () => {
    const custom = policy({ type: 'custom', customDelaysMs: [100, 5000, 30_000] });
    expect([1, 2, 3, 4, 9].map((n) => computeBackoffDelay(custom, n))).toEqual([
      100, 5000, 30_000, 30_000, 30_000,
    ]);
  });

  it('spreads the delay within the jitter band', () => {
    const jittered = policy({ type: 'fixed', delayMs: 1000, jitter: 0.5 });
    expect(computeBackoffDelay(jittered, 1, () => 0)).toBe(500);
    expect(computeBackoffDelay(jittered, 1, () => 0.5)).toBe(1000);
    expect(computeBackoffDelay(jittered, 1, () => 0.999999)).toBe(1500);
  });

  it('never exceeds maxDelayMs even with jitter', () => {
    const jittered = policy({ jitter: 1, maxDelayMs: 4000 });
    expect(computeBackoffDelay(jittered, 10, () => 0.999)).toBeLessThanOrEqual(4000);
  });

  it('treats a zero attempt count like the first failure', () => {
    expect(computeBackoffDelay(policy(), 0)).toBe(1000);
  });
});
