import { Injectable } from '@nestjs/common';
import type { JobStatus } from '@jobflow/db';
import { PrismaService } from '../../infra/prisma.service';
import { QueueHealthService } from '../queues/queue-health.service';

export const RANGES = {
  '1h': { windowMs: 3_600_000, bucket: '1 minute', bucketMs: 60_000 },
  '24h': { windowMs: 86_400_000, bucket: '30 minutes', bucketMs: 1_800_000 },
  '7d': { windowMs: 7 * 86_400_000, bucket: '6 hours', bucketMs: 21_600_000 },
} as const;

export type Range = keyof typeof RANGES;

interface BucketRow {
  bucket: Date;
  succeeded: number;
  failed: number;
  p95: number | null;
  avg: number | null;
}

@Injectable()
export class MetricsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queueHealth: QueueHealthService,
  ) {}

  async dashboard(organizationId: string, range: Range) {
    const { windowMs, bucket, bucketMs } = RANGES[range];
    const now = Date.now();
    // Align to bucket boundaries so consecutive polls produce the same buckets.
    const since = new Date(Math.floor((now - windowMs) / bucketMs) * bucketMs);

    const [
      statusCounts,
      deadLettered,
      buckets,
      latency,
      queueLatency,
      distribution,
      workers,
      recent,
      queues,
    ] = await Promise.all([
      this.prisma.job.groupBy({
        by: ['status'],
        where: { organizationId },
        _count: { _all: true },
      }),
      this.prisma.job.count({
        where: { organizationId, status: 'FAILED', deadLetteredAt: { not: null } },
      }),
      this.prisma.$queryRaw<BucketRow[]>`
          SELECT date_bin(${bucket}::interval, "finishedAt", ${since}) AS bucket,
                 count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS succeeded,
                 count(*) FILTER (WHERE status IN ('FAILED', 'TIMED_OUT', 'STALLED'))::int AS failed,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs") AS p95,
                 avg("durationMs")::float AS avg
          FROM "JobExecution"
          WHERE "organizationId" = ${organizationId}::uuid AND "finishedAt" >= ${since}
          GROUP BY 1 ORDER BY 1`,
      this.prisma.$queryRaw<
        { avg: number | null; p50: number | null; p95: number | null; p99: number | null }[]
      >`
          SELECT avg("durationMs")::float AS avg,
                 percentile_cont(0.5) WITHIN GROUP (ORDER BY "durationMs") AS p50,
                 percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs") AS p95,
                 percentile_cont(0.99) WITHIN GROUP (ORDER BY "durationMs") AS p99
          FROM "JobExecution"
          WHERE "organizationId" = ${organizationId}::uuid AND "finishedAt" >= ${since} AND status = 'SUCCEEDED'`,
      // Time from creation (or scheduled time) to first start: how long jobs wait for a worker.
      this.prisma.$queryRaw<{ avg: number | null; p95: number | null }[]>`
          SELECT avg(wait)::float AS avg, percentile_cont(0.95) WITHIN GROUP (ORDER BY wait) AS p95
          FROM (
            SELECT extract(epoch FROM ("startedAt" - coalesce("scheduledFor", "createdAt"))) * 1000 AS wait
            FROM "Job"
            WHERE "organizationId" = ${organizationId}::uuid AND "startedAt" >= ${since}
          ) w`,
      this.prisma.job.groupBy({
        by: ['queueId'],
        where: { organizationId, createdAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.worker.findMany({
        where: { OR: [{ organizationId }, { organizationId: null }], status: { not: 'OFFLINE' } },
        select: {
          id: true,
          name: true,
          status: true,
          activeJobs: true,
          concurrency: true,
          cpuPercent: true,
          memoryRssMb: true,
        },
      }),
      this.prisma.jobEvent.findMany({
        where: { organizationId },
        orderBy: { id: 'desc' },
        take: 20,
      }),
      this.prisma.queue.findMany({
        where: { organizationId },
        select: { id: true, name: true, isPaused: true },
      }),
    ]);

    const totals = Object.fromEntries(
      statusCounts.map((r) => [r.status, r._count._all]),
    ) as Partial<Record<JobStatus, number>>;
    const series = fillBuckets(buckets, since.getTime(), now, bucketMs);
    const succeeded = series.reduce((n, b) => n + b.succeeded, 0);
    const failed = series.reduce((n, b) => n + b.failed, 0);
    const queueNames = new Map(queues.map((q) => [q.id, q.name]));

    const stats = await this.queueHealth.statsFor(
      organizationId,
      queues.map((q) => q.id),
    );
    const healthCounts = { healthy: 0, degraded: 0, failed: 0 };
    for (const q of queues) {
      const report = this.queueHealth.assess(q, stats.get(q.id)!);
      healthCounts[report.health]++;
    }

    const capacity = workers.reduce((n, w) => n + w.concurrency, 0);
    const busy = workers.reduce((n, w) => n + w.activeJobs, 0);

    return {
      range,
      generatedAt: new Date(now).toISOString(),
      totals: {
        all: statusCounts.reduce((n, r) => n + r._count._all, 0),
        waiting: totals.WAITING ?? 0,
        delayed: totals.DELAYED ?? 0,
        active: totals.ACTIVE ?? 0,
        completed: totals.COMPLETED ?? 0,
        failed: totals.FAILED ?? 0,
        retrying: totals.RETRYING ?? 0,
        cancelled: totals.CANCELLED ?? 0,
        stalled: totals.STALLED ?? 0,
        deadLettered,
      },
      throughput: {
        perMinute: (succeeded + failed) / (windowMs / 60_000),
        succeeded,
        failed,
        failureRate: succeeded + failed === 0 ? 0 : failed / (succeeded + failed),
        series,
      },
      latency: { execution: latency[0] ?? null, wait: queueLatency[0] ?? null },
      queues: { count: queues.length, health: healthCounts },
      queueDistribution: distribution
        .map((d) => ({
          queueId: d.queueId,
          name: queueNames.get(d.queueId) ?? d.queueId,
          count: d._count._all,
        }))
        .sort((a, b) => b.count - a.count),
      workers: {
        online: workers.filter((w) => w.status === 'ONLINE').length,
        draining: workers.filter((w) => w.status === 'DRAINING').length,
        utilization: capacity === 0 ? 0 : busy / capacity,
        items: workers,
      },
      recentActivity: recent.map((e) => ({ ...e, id: e.id.toString() })),
    };
  }
}

function fillBuckets(rows: BucketRow[], start: number, end: number, step: number) {
  const byTime = new Map(rows.map((r) => [new Date(r.bucket).getTime(), r]));
  const series = [];
  for (let t = start; t <= end; t += step) {
    const row = byTime.get(t);
    series.push({
      bucket: new Date(t).toISOString(),
      succeeded: row?.succeeded ?? 0,
      failed: row?.failed ?? 0,
      p95Ms: row?.p95 ?? null,
      avgMs: row?.avg ?? null,
    });
  }
  return series;
}
