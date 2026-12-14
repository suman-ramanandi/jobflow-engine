import { Injectable } from '@nestjs/common';
import { Prisma, type JobStatus, type Queue } from '@jobflow/db';
import { PrismaService } from '../../infra/prisma.service';

export type QueueHealth = 'healthy' | 'degraded' | 'failed';

export interface QueueStats {
  counts: Record<JobStatus, number>;
  recent: { succeeded: number; failed: number; failureRate: number };
  oldestWaitingAt: Date | null;
  workersOnline: number;
}

export interface QueueHealthReport {
  status: 'active' | 'paused';
  health: QueueHealth;
  reasons: string[];
}

const RECENT_WINDOW_MS = 15 * 60 * 1000;
const STALE_BACKLOG_MS = 5 * 60 * 1000;
const EMPTY_COUNTS: Record<JobStatus, number> = {
  WAITING: 0,
  DELAYED: 0,
  ACTIVE: 0,
  COMPLETED: 0,
  FAILED: 0,
  RETRYING: 0,
  CANCELLED: 0,
  STALLED: 0,
};

@Injectable()
export class QueueHealthService {
  constructor(private readonly prisma: PrismaService) {}

  /** Stats for many queues of one organization in a fixed number of queries. */
  async statsFor(organizationId: string, queueIds: string[]): Promise<Map<string, QueueStats>> {
    const stats = new Map<string, QueueStats>(
      queueIds.map((id) => [
        id,
        {
          counts: { ...EMPTY_COUNTS },
          recent: { succeeded: 0, failed: 0, failureRate: 0 },
          oldestWaitingAt: null,
          workersOnline: 0,
        },
      ]),
    );
    if (queueIds.length === 0) return stats;

    const since = new Date(Date.now() - RECENT_WINDOW_MS);
    const [counts, recent, oldest, workers] = await Promise.all([
      this.prisma.job.groupBy({
        by: ['queueId', 'status'],
        where: { organizationId, queueId: { in: queueIds } },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<{ queueId: string; ok: boolean; count: number }[]>`
        SELECT j."queueId", e.status = 'SUCCEEDED' AS ok, count(*)::int AS count
        FROM "JobExecution" e
        JOIN "Job" j ON j.id = e."jobId"
        WHERE e."organizationId" = ${organizationId}::uuid
          AND e."finishedAt" >= ${since}
          AND j."queueId" IN (${Prisma.join(queueIds.map((id) => Prisma.sql`${id}::uuid`))})
          AND e.status <> 'CANCELLED'
        GROUP BY 1, 2`,
      // One index probe per queue; a GROUP BY with min() read every waiting job.
      this.prisma.$queryRaw<{ queueId: string; createdAt: Date }[]>`
        SELECT q.id AS "queueId", o."createdAt"
        FROM unnest(${queueIds}::uuid[]) AS q(id)
        CROSS JOIN LATERAL (
          SELECT "createdAt" FROM "Job"
          WHERE "organizationId" = ${organizationId}::uuid AND "queueId" = q.id AND status = 'WAITING'
          ORDER BY "createdAt" LIMIT 1
        ) o`,
      this.prisma.worker.findMany({
        where: { status: 'ONLINE', OR: [{ organizationId }, { organizationId: null }] },
        select: { queueIds: true },
      }),
    ]);

    for (const row of counts) stats.get(row.queueId)!.counts[row.status] = row._count._all;
    for (const row of recent) {
      const s = stats.get(row.queueId)!;
      if (row.ok) s.recent.succeeded += row.count;
      else s.recent.failed += row.count;
    }
    for (const row of oldest) stats.get(row.queueId)!.oldestWaitingAt = row.createdAt;
    for (const [id, s] of stats) {
      const total = s.recent.succeeded + s.recent.failed;
      s.recent.failureRate = total === 0 ? 0 : s.recent.failed / total;
      // A worker with no explicit subscription list serves every queue.
      s.workersOnline = workers.filter(
        (w) => w.queueIds.length === 0 || w.queueIds.includes(id),
      ).length;
    }
    return stats;
  }

  assess(queue: Pick<Queue, 'isPaused'>, stats: QueueStats, now = Date.now()): QueueHealthReport {
    const reasons: string[] = [];
    let health: QueueHealth = 'healthy';
    const escalate = (to: QueueHealth, reason: string) => {
      reasons.push(reason);
      if (to === 'failed' || health === 'healthy') health = to;
    };

    const finished = stats.recent.succeeded + stats.recent.failed;
    const pct = Math.round(stats.recent.failureRate * 100);
    if (finished >= 5 && stats.recent.failureRate >= 0.5) {
      escalate('failed', `${pct}% of attempts failed in the last 15 minutes`);
    } else if (finished >= 5 && stats.recent.failureRate >= 0.1) {
      escalate('degraded', `${pct}% of attempts failed in the last 15 minutes`);
    }

    const backlog = stats.counts.WAITING + stats.counts.RETRYING + stats.counts.STALLED;
    if (!queue.isPaused && backlog > 0 && stats.workersOnline === 0) {
      escalate('failed', 'Jobs are waiting but no worker is online for this queue');
    }
    if (
      !queue.isPaused &&
      stats.oldestWaitingAt &&
      now - stats.oldestWaitingAt.getTime() > STALE_BACKLOG_MS
    ) {
      escalate('degraded', 'The oldest waiting job has been queued for more than 5 minutes');
    }

    return { status: queue.isPaused ? 'paused' : 'active', health, reasons };
  }
}
