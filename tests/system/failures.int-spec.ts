import { createPrismaClient } from '@jobflow/db';
import { JobFlowClient } from '@jobflow/sdk';
import {
  BULL_PREFIX,
  bullQueueName,
  BullQueueRegistry,
  createRedis,
  ScheduleSync,
  submitJob,
} from '@jobflow/shared';
import { Prisma, type PrismaClient } from '@jobflow/db';
import type { JobFlowWorker } from '@jobflow/worker';
import { Worker as BullWorker, type Job as BullJob } from 'bullmq';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import pino from 'pino';
import { WorkerMetrics } from '../../apps/worker/src/metrics';
import { JobProcessor } from '../../apps/worker/src/processor';
import { BrokerRepair } from '../../apps/scheduler/src/broker-repair';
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

  describe('a worker that lost its claim', () => {
    let tenant: Tenant;
    beforeAll(async () => {
      ({ tenant } = await freshTenant());
    });

    function processorFor(handler: () => Promise<unknown>, db: PrismaClient = prisma) {
      return new JobProcessor({
        prisma: db,
        handlers: { slow: handler },
        workerId: randomUUID(),
        log: silent,
        metrics: new WorkerMetrics(),
      });
    }

    async function waitingJob() {
      return prisma.job.create({
        data: {
          organizationId: tenant.organizationId,
          applicationId: tenant.applicationId,
          queueId: tenant.queueId,
          name: 'slow',
          payload: {},
          status: 'WAITING',
          maxAttempts: 3,
          timeoutMs: 30_000,
          backoff: { type: 'fixed', delayMs: 0, maxDelayMs: 0, jitter: 0, customDelaysMs: [] },
        },
      });
    }

    // Same shape BullMQ hands the processor after a stalled job is picked up again.
    const delivery = (id: string) =>
      ({ id, data: {}, attemptsMade: 0, attemptsStarted: 1 }) as unknown as BullJob;

    it('does not overwrite the result of the worker that took the job over', async () => {
      const job = await waitingJob();
      let finishFrozen!: (v: string) => void;
      const frozen = processorFor(() => new Promise((r) => (finishFrozen = r)));
      const takeover = processorFor(async () => 'fresh');

      const late = frozen.process(delivery(job.id), undefined, 'default');
      await eventually(
        () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
        (j) => j.status === 'ACTIVE',
      );
      // The frozen worker's lock expired and BullMQ handed the job to someone else.
      await expect(takeover.process(delivery(job.id), undefined, 'default')).resolves.toEqual({
        ok: true,
      });
      finishFrozen('stale');
      await expect(late).resolves.toEqual({ superseded: true });

      const row = await prisma.job.findUniqueOrThrow({
        where: { id: job.id },
        include: { executions: { orderBy: { startedAt: 'asc' } } },
      });
      expect(row.status).toBe('COMPLETED');
      expect(row.result).toBe('fresh');
      expect(row.executions.map((e) => e.status)).toEqual(['STALLED', 'SUCCEEDED']);
      expect(await prisma.jobEvent.count({ where: { jobId: job.id, type: 'job.completed' } })).toBe(
        1,
      );
    });

    it('does not mark a job for retry while the new owner is still running it', async () => {
      const job = await waitingJob();
      let failFrozen!: (e: Error) => void;
      let finishTakeover!: (v: string) => void;
      const frozen = processorFor(() => new Promise((_, reject) => (failFrozen = reject)));
      const takeover = processorFor(() => new Promise((r) => (finishTakeover = r)));
      const isActive = () =>
        eventually(
          () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
          (j) => j.status === 'ACTIVE',
        );

      const late = frozen.process(delivery(job.id), undefined, 'default');
      const first = await isActive();
      const current = takeover.process(delivery(job.id), undefined, 'default');
      await eventually(
        () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
        (j) => j.workerId !== first.workerId,
      );

      failFrozen(new Error('connection reset'));
      await expect(late).rejects.toThrow('connection reset');
      const during = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(during.status).toBe('ACTIVE');
      expect(during.errorMessage).toBeNull();

      finishTakeover('fresh');
      await expect(current).resolves.toEqual({ ok: true });
      const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(row.status).toBe('COMPLETED');
    });

    it('records the waiting event even when a worker claims the job before enqueue returns', async () => {
      const queue = await prisma.queue.findUniqueOrThrow({ where: { id: tenant.queueId } });
      // A worker so fast that it claims the job while BullMQ's add is still returning.
      const racingRegistry = {
        enqueue: async (job: { id: string }) => {
          await prisma.job.update({ where: { id: job.id }, data: { status: 'ACTIVE' } });
        },
      } as unknown as BullQueueRegistry;

      const { job } = await submitJob(prisma, racingRegistry, {
        queue,
        name: 'slow',
        payload: {},
      });
      const events = await prisma.jobEvent.findMany({
        where: { jobId: job.id },
        orderBy: { id: 'asc' },
      });
      expect(events.map((e) => e.type)).toEqual(['job.created', 'job.waiting']);
    });

    it('keeps a successful result when Postgres is briefly down at completion', async () => {
      const job = await waitingJob();
      let outageWrites = 0;
      // Every transaction fails while the "outage" lasts; the claim happens before it starts.
      const flaky = new Proxy(prisma, {
        get(target, prop, receiver) {
          if (prop !== '$transaction') return Reflect.get(target, prop, receiver);
          return (...args: Parameters<PrismaClient['$transaction']>) => {
            if (outageWrites > 0) {
              outageWrites--;
              return Promise.reject(
                new Prisma.PrismaClientKnownRequestError("Can't reach database server", {
                  code: 'P1001',
                  clientVersion: Prisma.prismaVersion.client,
                }),
              );
            }
            return target.$transaction(...args);
          };
        },
      });
      let runs = 0;
      const processor = processorFor(async () => {
        runs++;
        outageWrites = 6;
        return 'done';
      }, flaky);

      await expect(processor.process(delivery(job.id), undefined, 'default')).resolves.toEqual({
        ok: true,
      });
      const row = await prisma.job.findUniqueOrThrow({
        where: { id: job.id },
        include: { executions: true },
      });
      expect(runs).toBe(1);
      expect(row.status).toBe('COMPLETED');
      expect(row.result).toBe('done');
      expect(row.executions.map((e) => e.status)).toEqual(['SUCCEEDED']);
    }, 30_000);
  });

  it('refuses to retry a job until its worker has let go of it', async () => {
    const { tenant, client } = await freshTenant();
    const job = await client.jobs.create({ queue: 'default', name: 'slow', payload: {} });
    const connection = createRedis(process.env.REDIS_URL!, { blocking: true });
    const broker = new BullWorker(bullQueueName(tenant.queueId), null, {
      connection,
      prefix: BULL_PREFIX,
    });
    // A worker is still inside the handler when someone cancels and immediately retries.
    const taken = await broker.getNextJob('stopping-worker');
    expect(taken?.id).toBe(job.id);
    await client.jobs.cancel(job.id);

    await expect(client.jobs.retry(job.id)).rejects.toMatchObject({ status: 409 });

    await taken!.moveToCompleted({ cancelled: true }, 'stopping-worker', false);
    await broker.close();
    connection.disconnect();
    const retried = await client.jobs.retry(job.id);
    expect(retried.status).toBe('WAITING');
    expect(await registry.get(tenant.queueId).getJobState(job.id)).toBe('prioritized');
  });

  describe('when Redis loses its data', () => {
    const scheduleSync = new ScheduleSync(redis);
    const maintenance = new Maintenance(prisma, registry, scheduleSync, {} as never, silent);
    const repair = new BrokerRepair(
      prisma,
      registry,
      redis,
      { restoreSchedulers: () => maintenance.syncSchedules().then(() => undefined) },
      silent,
    );

    let tenant: Tenant;
    let client: JobFlowClient;
    beforeAll(async () => {
      ({ tenant, client } = await freshTenant({ concurrency: 7 }));
    });
    afterAll(() => scheduleSync.close());

    async function rowJob(data: Partial<Prisma.JobUncheckedCreateInput> = {}) {
      return prisma.job.create({
        data: {
          organizationId: tenant.organizationId,
          applicationId: tenant.applicationId,
          queueId: tenant.queueId,
          name: 'echo',
          payload: {},
          status: 'WAITING',
          maxAttempts: 1,
          timeoutMs: 1_000,
          backoff: { type: 'fixed', delayMs: 0, maxDelayMs: 0, jitter: 0, customDelaysMs: [] },
          ...data,
        },
      });
    }

    it('rebuilds queued jobs, queue limits and schedules after a FLUSHDB', async () => {
      await repair.check();
      const job = await client.jobs.create({ queue: 'default', name: 'echo', payload: {} });
      const schedule = await prisma.schedule.create({
        data: {
          organizationId: tenant.organizationId,
          applicationId: tenant.applicationId,
          queueId: tenant.queueId,
          name: 'nightly',
          jobName: 'echo',
          payload: {},
          cronExpression: '0 3 * * *',
        },
      });
      await scheduleSync.apply(schedule);
      const bull = registry.get(tenant.queueId);
      expect(await bull.getJobState(job.id)).toBe('prioritized');

      await redis.flushdb();
      expect(await bull.getJobState(job.id)).toBe('unknown');

      expect(await repair.check()).toBe(true);
      expect(await repair.check()).toBe(false);
      expect(await bull.getGlobalConcurrency()).toBe(7);
      const schedulers = await scheduleSync.queue.getJobSchedulers(0, -1);
      expect(schedulers.map((s) => s.key)).toContain(schedule.id);

      workers.push(
        await startWorker({ echo: async () => 'ok' }, { WORKER_QUEUES: tenant.queueId }),
      );
      const done = await client.jobs.waitFor(job.id, { timeoutMs: 20_000, intervalMs: 200 });
      expect(done.status).toBe('COMPLETED');
      expect(done.attempts).toBe(1);
    });

    it('re-runs a job whose worker died and whose BullMQ entry is gone', async () => {
      const hourAgo = new Date(Date.now() - 3_600_000);
      const job = await rowJob({
        status: 'ACTIVE',
        attempts: 1,
        maxAttempts: 2,
        startedAt: hourAgo,
        enqueuedAt: hourAgo,
      });
      workers.push(
        await startWorker({ echo: async () => 'again' }, { WORKER_QUEUES: tenant.queueId }),
      );

      expect(await repair.sweepAbandoned()).toBeGreaterThanOrEqual(1);
      const done = await eventually(
        () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
        (j) => j.status === 'COMPLETED',
      );
      // The interrupted attempt is retried, not counted twice.
      expect(done.attempts).toBe(1);
    });

    it('dead-letters a job that BullMQ finished but Postgres never heard about', async () => {
      const hourAgo = new Date(Date.now() - 3_600_000);
      const job = await rowJob({
        status: 'ACTIVE',
        attempts: 1,
        startedAt: hourAgo,
        enqueuedAt: hourAgo,
      });
      await registry.enqueue(job);
      // Take the job and fail it the way a worker does when it can't record the outcome.
      const connection = createRedis(process.env.REDIS_URL!, { blocking: true });
      const broker = new BullWorker(bullQueueName(tenant.queueId), null, {
        connection,
        prefix: BULL_PREFIX,
      });
      const taken = await broker.getNextJob('test-token');
      expect(taken?.id).toBe(job.id);
      await taken!.moveToFailed(new Error('result could not be recorded'), 'test-token');
      expect(await registry.get(tenant.queueId).getJobState(job.id)).toBe('failed');
      await broker.close();
      connection.disconnect();

      expect(await repair.sweepAbandoned()).toBeGreaterThanOrEqual(1);
      const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
      expect(row.status).toBe('FAILED');
      expect(row.deadLetterReason).toBe('outcome_not_recorded');
    });
  });
});
