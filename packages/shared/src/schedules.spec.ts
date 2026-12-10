import { isValidCron, isValidTimezone, nextCronRun, nextRunFor } from './schedules';

describe('schedule helpers', () => {
  it('evaluates cron expressions in the schedule timezone', () => {
    const after = new Date('2026-03-01T00:00:00Z');
    // 09:00 in Kolkata (UTC+5:30) is 03:30 UTC.
    expect(nextCronRun('0 9 * * *', 'Asia/Kolkata', after).toISOString()).toBe(
      '2026-03-01T03:30:00.000Z',
    );
  });

  it('follows daylight saving changes', () => {
    // New York moves to EDT on 2026-03-08, so 09:00 local shifts from 14:00Z to 13:00Z.
    const before = nextCronRun('0 9 * * *', 'America/New_York', new Date('2026-03-07T12:00:00Z'));
    const after = nextCronRun('0 9 * * *', 'America/New_York', new Date('2026-03-08T12:00:00Z'));
    expect(before.toISOString()).toBe('2026-03-07T14:00:00.000Z');
    expect(after.toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });

  it('validates cron and timezone input', () => {
    expect(isValidCron('*/5 * * * *')).toBe(true);
    expect(isValidCron('every tuesday')).toBe(false);
    expect(isValidTimezone('Europe/Berlin')).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
  });

  it('returns no next run for paused or past one-time schedules', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const base = { cronExpression: null, timezone: 'UTC', isPaused: false };
    expect(nextRunFor({ ...base, runAt: new Date('2025-12-31T00:00:00Z') }, now)).toBeNull();
    expect(
      nextRunFor({ ...base, runAt: new Date('2026-01-02T00:00:00Z') }, now)?.toISOString(),
    ).toBe('2026-01-02T00:00:00.000Z');
    expect(
      nextRunFor({ ...base, cronExpression: '* * * * *', isPaused: true, runAt: null }, now),
    ).toBeNull();
  });
});
