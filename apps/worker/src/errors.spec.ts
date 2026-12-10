import { isPermanent, JobTimeoutError, PermanentJobError, UnknownJobError } from './errors';

describe('isPermanent', () => {
  it('recognises PermanentJobError and subclasses', () => {
    expect(isPermanent(new PermanentJobError('bad input'))).toBe(true);
    expect(isPermanent(new UnknownJobError('x', 'q'))).toBe(true);
  });

  // Handlers loaded from another copy of @jobflow/worker throw a different class.
  it('accepts errors that only share the name', () => {
    const foreign = new Error('nope');
    foreign.name = 'PermanentJobError';
    expect(isPermanent(foreign)).toBe(true);
  });

  it('treats everything else as retryable', () => {
    expect(isPermanent(new Error('flaky'))).toBe(false);
    expect(isPermanent(new JobTimeoutError(1000))).toBe(false);
    expect(isPermanent('a string')).toBe(false);
  });
});
