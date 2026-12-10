export type BackoffKind = 'fixed' | 'exponential' | 'custom';

export interface BackoffPolicy {
  type: BackoffKind;
  delayMs: number;
  maxDelayMs: number;
  /** Fraction of the computed delay used as +/- random spread. 0 disables jitter. */
  jitter: number;
  customDelaysMs: number[];
}

/**
 * Delay before the next attempt, given how many attempts have already failed.
 * `random` is injectable so tests can pin the jitter.
 */
export function computeBackoffDelay(
  policy: BackoffPolicy,
  attemptsMade: number,
  random: () => number = Math.random,
): number {
  const failures = Math.max(1, attemptsMade);
  let base: number;

  switch (policy.type) {
    case 'fixed':
      base = policy.delayMs;
      break;
    case 'exponential':
      // 2^30 already overflows any sane maxDelay; clamping the exponent avoids Infinity.
      base = policy.delayMs * 2 ** Math.min(failures - 1, 30);
      break;
    case 'custom': {
      const delays = policy.customDelaysMs.length > 0 ? policy.customDelaysMs : [policy.delayMs];
      base = delays[Math.min(failures - 1, delays.length - 1)];
      break;
    }
  }

  base = Math.min(base, policy.maxDelayMs);

  if (policy.jitter > 0) {
    const spread = base * policy.jitter;
    base = base - spread + random() * spread * 2;
  }

  return Math.max(0, Math.round(Math.min(base, policy.maxDelayMs)));
}
