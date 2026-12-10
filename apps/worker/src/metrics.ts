import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export class WorkerMetrics {
  readonly registry = new Registry();

  readonly jobs = new Counter({
    name: 'jobflow_worker_jobs_total',
    help: 'Job attempts finished by this worker, by outcome',
    labelNames: ['queue', 'outcome'],
    registers: [this.registry],
  });

  readonly duration = new Histogram({
    name: 'jobflow_worker_job_duration_seconds',
    help: 'Handler execution time',
    labelNames: ['queue', 'outcome'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300],
    registers: [this.registry],
  });

  readonly active = new Gauge({
    name: 'jobflow_worker_active_jobs',
    help: 'Jobs currently running on this worker',
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry, prefix: 'jobflow_worker_' });
  }
}
