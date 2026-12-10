import { createPrismaClient } from '@jobflow/db';
import { JobFlowClient } from '@jobflow/sdk';
import { BullQueueRegistry, createRedis } from '@jobflow/shared';
import type { JobFlowWorker } from '@jobflow/worker';
import type { Job as BullJob } from 'bullmq';
import { fork } from 'node:child_process';
import { join } from 'node:path';
import pino from 'pino';
import { Maintenance } from '../../apps/scheduler/src/maintenance';
import { ScheduleRunner } from '../../apps/scheduler/src/schedule-runner';
import {
  createTenant,
  eventually,
  sleep,
  startApi,
  startWorker,
  type RunningApi,
  type Tenant,
} from './harness';

const silent = pino({ level: 'silent' });

describe('failure handling', () => {
  let api: RunningApi;
  const prisma = createPrismaClient();
  const redis = createRedis(process.env.REDIS_URL!);
  const registry = new BullQueueRegistry(redis);
  const workers: JobFlowWorker[] = [];

  beforeAll(async () => {
    api = await startApi();
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.stop()));
  });

  afterAll(async () => {
    await api.close();
    await registry.close();
    redis.disconnect();
    await prisma.$disconnect();
  });

  async function freshTenant(
    config: Record<string, unknown> = {},
  ): Promise<{ tenant: Tenant; client: JobFlowClient }> {
    const tenant = await createTenant(api.http, { concurrency: 50, ...config });
    return { tenant, client: new JobFlowClient({ baseUrl: api.baseUrl, apiKey: tenant.apiKey }) };
  }

  it('runs each job once when several workers compete for a queue', async () => {
    const { tenant, client } = await freshTenant();
    const runs = new Map<string, number>();
    const handlers = {
      count: async ({ id }: { id: string }) => {
        runs.set(id, (runs.get(id) ?? 0) + 1);
        await sleep(5);
      },
    };
    for (let i = 0; i < 3; i++) {
      workers.push(
        await startWorker(handlers, { WORKER_QUEUES: tenant.queueId, WORKER_CONCURRENCY: '5' }),
      );
    }

    const jobs = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        client.jobs.create({ queue: 'default', name: 'count', payload: { i } }),
      ),
    );
    await eventually(
      () => prisma.job.count({ where: { queueId: tenant.queueId, status: 'COMPLETED' } }),
      (n) => n === jobs.length,
      20_000,
    );

    expect([...runs.values()].every((n) => n === 1)).toBe(true);
    expect(runs.size).toBe(60);
    const byWorker = await prisma.jobExecution.groupBy({
      by: ['workerId'],
      where: { job: { queueId: tenant.queueId } },
      _count: { _all: true },
    });
    expect(byWorker.length).toBeGreaterThan(1);
  });

  it('recovers a job from a worker that was killed mid-execution', async () => {
    const { tenant, client } = await freshTenant();
    const env = {
      ...process.env,
      WORKER_QUEUES: tenant.queueId,
      WORKER_LOCK_DURATION_MS: '5000',
      // The stalled check is coordinated through Redis, so every worker needs the same interval.
      WORKER_STALLED_INTERVAL_MS: '1000',
      WORKER_HEARTBEAT_MS: '1000',
    };
    const child = fork(join(__dirname, 'fixtures/hanging-worker.js'), { env, stdio: 'ignore' });
    const crashedWorkerId = await new Promise<string>((resolve) =>
      child.once('message', (m: { workerId: string }) => resolve(m.workerId)),
    );

    const job = await client.jobs.create({ queue: 'default', name: 'hang', payload: {} });
    await eventually(
      () => client.jobs.get(job.id),
      (j) => j.status === 'ACTIVE' && j.workerId === crashedWorkerId,
    );
    child.kill('SIGKILL');

    workers.push(
      await startWorker(
        { hang: async () => 'recovered' },
        {
          WORKER_QUEUES: tenant.queueId,
          WORKER_LOCK_DURATION_MS: '5000',
          WORKER_STALLED_INTERVAL_MS: '1000',
        },
      ),
    );
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 30_000, intervalMs: 200 });

    expect(done.status).toBe('COMPLETED');
    expect(done.result).toBe('recovered');
    expect(done.executions.map((e) => e.status)).toEqual(['STALLED', 'SUCCEEDED']);
    // Stall recovery doesn't spend one of the job's attempts.
    expect(done.attempts).toBe(1);

    const maintenance = new Maintenance(
      prisma,
      registry,
      {} as never,
      { WORKER_OFFLINE_AFTER_MS: 5_000 } as never,
      silent,
    );
    await sleep(5_500);
    await maintenance.sweepWorkers();
    const crashed = await prisma.worker.findUniqueOrThrow({ where: { id: crashedWorkerId } });
    expect(crashed.status).toBe('OFFLINE');
  });

  it('keeps going after Redis drops every client connection', async () => {
    const { tenant, client } = await freshTenant();
    workers.push(await startWorker({ echo: async () => 'ok' }, { WORKER_QUEUES: tenant.queueId }));

    const admin = createRedis(process.env.REDIS_URL!);
    await admin.client('KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
    admin.disconnect();

    const job = await client.jobs.create({ queue: 'default', name: 'echo', payload: {} });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 20_000, intervalMs: 200 });
    expect(done.status).toBe('COMPLETED');
  });

  it('finishes jobs when Postgres connections are terminated mid-run', async () => {
    const { tenant, client } = await freshTenant();
    workers.push(
      await startWorker(
        { work: async () => sleep(300).then(() => 'done') },
        { WORKER_QUEUES: tenant.queueId, WORKER_CONCURRENCY: '5' },
      ),
    );

    const jobs = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        client.jobs.create({ queue: 'default', name: 'work', payload: { i } }),
      ),
    );
    await sleep(150);
    // Only the worker's connections: the point is that the worker rides out the drop.
    const terminated = await prisma.$queryRaw<unknown[]>`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND application_name = 'jobflow-worker'`;
    expect(terminated.length).toBeGreaterThan(0);

    const finished = await Promise.all(
      jobs.map((j) => client.jobs.waitFor(j.id, { timeoutMs: 30_000, intervalMs: 200 })),
    );
    expect(finished.map((j) => j.status)).toEqual(jobs.map(() => 'COMPLETED'));
  });

  it('lets running jobs finish during a graceful shutdown', async () => {
    const { tenant, client } = await freshTenant();
    const worker = await startWorker(
      { work: async () => sleep(800).then(() => 'finished') },
      { WORKER_QUEUES: tenant.queueId },
    );

    const job = await client.jobs.create({ queue: 'default', name: 'work', payload: {} });
    await eventually(
      () => client.jobs.get(job.id),
      (j) => j.status === 'ACTIVE',
    );
    await worker.stop('test');

    const after = await client.jobs.get(job.id);
    expect(after.status).toBe('COMPLETED');
    const row = await prisma.worker.findUniqueOrThrow({ where: { id: worker.id } });
    expect(row.status).toBe('OFFLINE');
  });

  it('creates one job when overlapping scheduler instances handle the same tick', async () => {
    const { tenant } = await freshTenant();
    const schedule = await prisma.schedule.create({
      data: {
        organizationId: tenant.organizationId,
        applicationId: tenant.applicationId,
        queueId: tenant.queueId,
        name: 'overlap',
        jobName: 'tick',
        payload: {},
        cronExpression: '* * * * *',
      },
    });

    const runners = [
      new ScheduleRunner(prisma, registry, silent),
      new ScheduleRunner(prisma, registry, silent),
    ];
    const tick = {
      id: `repeat:${schedule.id}:1767225600000`,
      data: { scheduleId: schedule.id },
    } as BullJob<{ scheduleId: string }>;

    const outcomes = await Promise.all(runners.map((r) => r.fire(tick)));
    expect(outcomes.sort()).toEqual(['duplicate', 'fired']);
    expect(await prisma.job.count({ where: { scheduleId: schedule.id } })).toBe(1);
  });

  it('re-enqueues jobs that were committed while Redis was unreachable', async () => {
    const { tenant } = await freshTenant();
    const job = await prisma.job.create({
      data: {
        organizationId: tenant.organizationId,
        applicationId: tenant.applicationId,
        queueId: tenant.queueId,
        name: 'echo',
        payload: {},
        status: 'WAITING',
        maxAttempts: 1,
        timeoutMs: 10_000,
        backoff: { type: 'fixed', delayMs: 0, maxDelayMs: 0, jitter: 0, customDelaysMs: [] },
        createdAt: new Date(Date.now() - 60_000),
      },
    });
    workers.push(
      await startWorker({ echo: async () => 'late but fine' }, { WORKER_QUEUES: tenant.queueId }),
    );

    const maintenance = new Maintenance(prisma, registry, {} as never, {} as never, silent);
    expect(await maintenance.reconcileEnqueue()).toBeGreaterThanOrEqual(1);

    const done = await eventually(
      () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
      (j) => j.status === 'COMPLETED',
    );
    expect(done.result).toBe('late but fine');
  });
});
