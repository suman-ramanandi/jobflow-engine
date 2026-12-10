import { Injectable } from '@nestjs/common';
import { BullQueueRegistry } from '@jobflow/shared';
import { collectDefaultMetrics, Gauge, Histogram, Registry } from 'prom-client';
import { PrismaService } from '../../infra/prisma.service';

/**
 * Control-plane metrics. Per-job counters and duration histograms are exported by
 * each worker on its own /metrics endpoint; Prometheus aggregates across them.
 */
@Injectable()
export class PrometheusService {
  readonly registry = new Registry();
  readonly httpDuration: Histogram<'method' | 'route' | 'status'>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bull: BullQueueRegistry,
  ) {
    collectDefaultMetrics({ register: this.registry, prefix: 'jobflow_api_' });

    this.httpDuration = new Histogram({
      name: 'jobflow_api_http_request_duration_seconds',
      help: 'HTTP request latency',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });

    const prismaRef = this.prisma;
    const bullRef = this.bull;

    new Gauge({
      name: 'jobflow_queue_jobs',
      help: 'Jobs currently held by the broker, by queue and state',
      labelNames: ['queue_id', 'queue', 'state'],
      registers: [this.registry],
      async collect() {
        this.reset();
        const queues = await prismaRef.queue.findMany({
          select: { id: true, name: true },
          take: 1000,
        });
        await Promise.all(
          queues.map(async (q) => {
            const counts = await bullRef
              .get(q.id)
              .getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'paused');
            for (const [state, value] of Object.entries(counts)) {
              this.set({ queue_id: q.id, queue: q.name, state }, value);
            }
          }),
        );
      },
    });

    new Gauge({
      name: 'jobflow_workers',
      help: 'Registered workers by status',
      labelNames: ['status'],
      registers: [this.registry],
      async collect() {
        this.reset();
        const rows = await prismaRef.worker.groupBy({ by: ['status'], _count: { _all: true } });
        for (const row of rows) this.set({ status: row.status.toLowerCase() }, row._count._all);
      },
    });

    new Gauge({
      name: 'jobflow_outbox_backlog',
      help: 'Outbox events not yet published',
      registers: [this.registry],
      async collect() {
        this.set(await prismaRef.outboxEvent.count({ where: { publishedAt: null } }));
      },
    });
  }
}
