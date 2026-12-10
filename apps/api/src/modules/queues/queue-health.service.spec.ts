import type { Queue } from '@jobflow/db';
import { QueueHealthService, type QueueStats } from './queue-health.service';

const service = new QueueHealthService({} as never);
const queue = { isPaused: false } as Queue;

function stats(overrides: Partial<QueueStats> = {}): QueueStats {
  return {
    counts: {
      WAITING: 0,
      DELAYED: 0,
      ACTIVE: 0,
      COMPLETED: 0,
      FAILED: 0,
      RETRYING: 0,
      CANCELLED: 0,
      STALLED: 0,
    },
    recent: { succeeded: 0, failed: 0, failureRate: 0 },
    oldestWaitingAt: null,
    workersOnline: 1,
    ...overrides,
  };
}

describe('QueueHealthService.assess', () => {
  it('reports an idle queue as healthy', () => {
    expect(service.assess(queue, stats())).toEqual({
      status: 'active',
      health: 'healthy',
      reasons: [],
    });
  });

  it('marks a queue degraded at a 10% failure rate', () => {
    const report = service.assess(
      queue,
      stats({ recent: { succeeded: 18, failed: 2, failureRate: 0.1 } }),
    );
    expect(report.health).toBe('degraded');
  });

  it('marks a queue failed when most attempts fail', () => {
    const report = service.assess(
      queue,
      stats({ recent: { succeeded: 2, failed: 8, failureRate: 0.8 } }),
    );
    expect(report.health).toBe('failed');
  });

  it('ignores the failure rate until there is enough data', () => {
    const report = service.assess(
      queue,
      stats({ recent: { succeeded: 0, failed: 2, failureRate: 1 } }),
    );
    expect(report.health).toBe('healthy');
  });

  it('fails a queue with backlog and no workers', () => {
    const counts = { ...stats().counts, WAITING: 3 };
    const report = service.assess(queue, stats({ counts, workersOnline: 0 }));
    expect(report.health).toBe('failed');
  });

  it('does not blame missing workers while paused', () => {
    const counts = { ...stats().counts, WAITING: 3 };
    const report = service.assess({ isPaused: true } as Queue, stats({ counts, workersOnline: 0 }));
    expect(report).toMatchObject({ status: 'paused', health: 'healthy' });
  });

  it('flags a stale backlog as degraded', () => {
    const now = Date.now();
    const report = service.assess(
      queue,
      stats({ oldestWaitingAt: new Date(now - 10 * 60_000) }),
      now,
    );
    expect(report.health).toBe('degraded');
  });
});
