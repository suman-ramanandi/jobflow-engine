import { JobFlowClient } from '@jobflow/sdk';
import { PermanentJobError, type JobFlowWorker } from '@jobflow/worker';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import {
  auth,
  createTenant,
  eventually,
  joinAs,
  startApi,
  startWorker,
  type RunningApi,
  type Tenant,
} from './harness';

describe('job lifecycle through the SDK, API and a worker', () => {
  let api: RunningApi;
  let tenant: Tenant;
  let client: JobFlowClient;
  let worker: JobFlowWorker;
  let flakyShouldFail = true;

  beforeAll(async () => {
    api = await startApi();
    tenant = await createTenant(api.http, {
      backoffType: 'FIXED',
      backoffDelayMs: 200,
      backoffJitter: 0,
      defaultMaxAttempts: 3,
    });
    client = new JobFlowClient({ baseUrl: api.baseUrl, apiKey: tenant.apiKey });
    worker = await startWorker(
      {
        echo: async ({ payload }) => ({ echoed: payload }),
        'always-fails': async ({ attempt }) => {
          throw new Error(`attempt ${attempt} failed`);
        },
        flaky: async () => {
          if (flakyShouldFail) throw new Error('not yet');
          return 'recovered';
        },
        'bad-input': async () => {
          throw new PermanentJobError('payload rejected');
        },
        slow: async ({ signal }) => {
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, 10_000);
            signal.addEventListener('abort', () => (clearTimeout(t), reject(signal.reason)));
          });
        },
      },
      { WORKER_QUEUES: tenant.queueId },
    );
  });

  afterAll(async () => {
    await worker.stop();
    await api.close();
  });

  it('processes a job submitted with the SDK and stores the result', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'echo',
      payload: { hello: 'world' },
    });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 15_000, intervalMs: 100 });

    expect(done.status).toBe('COMPLETED');
    expect(done.result).toEqual({ echoed: { hello: 'world' } });
    expect(done.executions).toHaveLength(1);
    expect(done.executions[0]).toMatchObject({ status: 'SUCCEEDED', attempt: 1 });
    expect(done.workerId).toBe(worker.id);
    const types = done.events.map((e) => e.type);
    expect(types).toEqual(['job.created', 'job.waiting', 'job.started', 'job.completed']);
  });

  it('retries with backoff and moves exhausted jobs to the dead letter queue', async () => {
    const job = await client.jobs.create({ queue: 'default', name: 'always-fails', payload: {} });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 15_000, intervalMs: 100 });

    expect(done).toMatchObject({
      status: 'FAILED',
      attempts: 3,
      deadLetterReason: 'max_attempts_exceeded',
    });
    expect(done.errorMessage).toBe('attempt 3 failed');
    expect(done.executions.map((e) => e.status)).toEqual(['FAILED', 'FAILED', 'FAILED']);
    expect(done.events.filter((e) => e.type === 'job.retrying')).toHaveLength(2);

    // Retries wait at least the configured backoff.
    const starts = done.executions.map((e) => Date.parse(e.startedAt));
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(180);

    const dlq = await client.deadLetter.list({ search: 'always-fails' });
    expect(dlq.data.map((j) => j.id)).toContain(job.id);
  });

  it('sends permanent failures straight to the dead letter queue', async () => {
    const job = await client.jobs.create({ queue: 'default', name: 'bad-input', payload: {} });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 10_000, intervalMs: 100 });
    expect(done).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      deadLetterReason: 'permanent_error',
    });
  });

  it('dead-letters jobs nobody has a handler for', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'no-such-handler',
      payload: {},
    });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 10_000, intervalMs: 100 });
    expect(done).toMatchObject({ status: 'FAILED', attempts: 1, deadLetterReason: 'unknown_job' });
  });

  it('retries a dead-lettered job once the cause is fixed', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'flaky',
      payload: {},
      options: { attempts: 1 },
    });
    await client.jobs.waitFor(job.id, { timeoutMs: 10_000, intervalMs: 100 });

    flakyShouldFail = false;
    await client.deadLetter.retry(job.id);
    const retried = await client.jobs.waitFor(job.id, { timeoutMs: 10_000, intervalMs: 100 });
    expect(retried.status).toBe('COMPLETED');
    expect(retried.deadLetteredAt).toBeNull();
    expect(retried.executions.map((e) => e.status)).toEqual(['FAILED', 'SUCCEEDED']);
  });

  it('bulk-retries the dead letter queue', async () => {
    flakyShouldFail = true;
    const jobs = await Promise.all(
      [1, 2, 3].map(() =>
        client.jobs.create({
          queue: 'default',
          name: 'flaky',
          payload: {},
          options: { attempts: 1 },
        }),
      ),
    );
    await Promise.all(
      jobs.map((j) => client.jobs.waitFor(j.id, { timeoutMs: 10_000, intervalMs: 100 })),
    );

    flakyShouldFail = false;
    const result = await client.deadLetter.bulkRetry({ jobIds: jobs.map((j) => j.id) });
    expect(result.retried).toBe(3);
    const finished = await Promise.all(
      jobs.map((j) => client.jobs.waitFor(j.id, { timeoutMs: 10_000, intervalMs: 100 })),
    );
    expect(finished.every((j) => j.status === 'COMPLETED')).toBe(true);
  });

  it('times out a job that runs too long', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'slow',
      payload: {},
      options: { attempts: 1, timeoutMs: 300 },
    });
    const done = await client.jobs.waitFor(job.id, { timeoutMs: 10_000, intervalMs: 100 });
    expect(done.status).toBe('FAILED');
    expect(done.executions[0].status).toBe('TIMED_OUT');
    expect(done.errorMessage).toMatch(/timeout/);
  });

  it('cancels a running job and aborts its handler', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'slow',
      payload: {},
      options: { timeoutMs: 30_000 },
    });
    await eventually(
      () => client.jobs.get(job.id),
      (j) => j.status === 'ACTIVE',
    );

    const cancelled = await client.jobs.cancel(job.id);
    expect(cancelled.status).toBe('CANCELLED');
    const after = await eventually(
      () => client.jobs.get(job.id),
      (j) => j.executions[0]?.status === 'CANCELLED',
    );
    expect(after.status).toBe('CANCELLED');
  });

  it('cancels a delayed job before it runs and replays it as a new job', async () => {
    const job = await client.jobs.create({
      queue: 'default',
      name: 'echo',
      payload: { n: 1 },
      options: { delayMs: 60_000 },
    });
    expect(job.status).toBe('DELAYED');
    await client.jobs.cancel(job.id);

    const replay = await client.jobs.replay(job.id);
    expect(replay.id).not.toBe(job.id);
    expect(replay.replayOfId).toBe(job.id);
    const done = await client.jobs.waitFor(replay.id, { timeoutMs: 10_000, intervalMs: 100 });
    expect(done.result).toEqual({ echoed: { n: 1 } });
  });

  it('returns the original job for a repeated idempotency key, even under concurrency', async () => {
    const submissions = await Promise.all(
      Array.from({ length: 8 }, () =>
        client.jobs.create({
          queue: 'default',
          name: 'echo',
          payload: { order: 42 },
          idempotencyKey: 'order-42',
        }),
      ),
    );
    expect(new Set(submissions.map((j) => j.id)).size).toBe(1);

    const conflict = await client.jobs
      .create({
        queue: 'default',
        name: 'echo',
        payload: { order: 43 },
        idempotencyKey: 'order-42',
      })
      .catch((e: unknown) => e);
    expect(conflict).toMatchObject({ status: 409, code: 'idempotency_conflict' });
  });

  it('frees an idempotency key once its job is deleted', async () => {
    const first = await client.jobs.create({
      queue: 'default',
      name: 'echo',
      payload: { n: 'once' },
      idempotencyKey: 'deleted-job',
    });
    await client.jobs.waitFor(first.id, { timeoutMs: 10_000, intervalMs: 100 });
    await client.jobs.remove(first.id);

    const second = await client.jobs.create({
      queue: 'default',
      name: 'echo',
      payload: { n: 'once' },
      idempotencyKey: 'deleted-job',
    });
    expect(second.id).not.toBe(first.id);
  });

  it('validates the Idempotency-Key header like the body field', async () => {
    await request(api.http)
      .post('/api/v1/jobs')
      .set(auth(tenant.apiKey))
      .set('Idempotency-Key', 'k'.repeat(3000))
      .send({ queue: 'default', name: 'echo', payload: {} })
      .expect(400);
  });

  it('rejects oversized payloads', async () => {
    const big = 'x'.repeat(5000);
    const err = await client.jobs
      .create({ queue: 'default', name: 'echo', payload: { big } })
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 413 });
  });

  it('pages through jobs with a stable cursor', async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await client.jobs.list({ limit: 3, cursor });
      for (const job of page.data) {
        expect(seen.has(job.id)).toBe(false);
        seen.add(job.id);
      }
      cursor = page.meta.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    const total = await request(api.http)
      .get('/api/v1/metrics')
      .set(auth(tenant.token))
      .expect(200);
    expect(seen.size).toBe(total.body.data.totals.all);
    expect(pages).toBeGreaterThan(1);
  });

  it('streams lifecycle events over the WebSocket', async () => {
    const socket: Socket = io(api.baseUrl, {
      auth: { token: tenant.token },
      transports: ['websocket'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', () => resolve());
        socket.on('connect_error', reject);
      });
      await socket.emitWithAck('subscribe', { types: ['job.*'] });

      const received: string[] = [];
      const completed = new Promise<void>((resolve) => {
        socket.on('event', (event: { type: string; data: { jobId: string } }) => {
          received.push(event.type);
          if (event.type === 'job.completed') resolve();
        });
      });
      await client.jobs.create({ queue: 'default', name: 'echo', payload: { live: true } });
      await completed;
      expect(received).toEqual(
        expect.arrayContaining(['job.created', 'job.started', 'job.completed']),
      );
    } finally {
      socket.disconnect();
    }
  });

  function connect(token: string): Promise<Socket> {
    const socket = io(api.baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
    });
    return new Promise((resolve, reject) => {
      socket.on('connect', () => resolve(socket));
      socket.on('connect_error', reject);
    });
  }

  it("does not stream one organization's events to another", async () => {
    const other = await createTenant(api.http);
    const outsider = await connect(other.token);
    const insider = await connect(tenant.token);
    try {
      const leaked: string[] = [];
      outsider.on('event', (e: { data: { jobId?: string } }) => leaked.push(e.data.jobId ?? ''));
      // Even asking for this tenant's queue by id must not widen the room.
      await outsider.emitWithAck('subscribe', { queueIds: [tenant.queueId] });
      const done = new Promise<void>((resolve) =>
        insider.on('event', (e: { type: string }) => e.type === 'job.completed' && resolve()),
      );
      const job = await client.jobs.create({ queue: 'default', name: 'echo', payload: {} });
      await done;
      expect(leaked).not.toContain(job.id);
    } finally {
      outsider.disconnect();
      insider.disconnect();
    }
  });

  it("closes a member's live connection as soon as they are removed", async () => {
    const member = await joinAs(api.http, tenant.token, tenant.organizationId, 'VIEWER');
    const socket = await connect(member.token);
    const revoked = new Promise<string>((resolve) => {
      socket.on('access_revoked', () => resolve('access_revoked'));
    });
    const closed = new Promise<string>((resolve) => socket.on('disconnect', (r) => resolve(r)));

    await request(api.http)
      .delete(`/api/v1/organizations/current/members/${member.memberId}`)
      .set(auth(tenant.token))
      .expect(204);

    expect(await revoked).toBe('access_revoked');
    expect(await closed).toBe('io server disconnect');
  });

  it('refuses WebSocket connections without a valid token', async () => {
    const socket = io(api.baseUrl, {
      auth: { token: 'nope' },
      transports: ['websocket'],
      reconnection: false,
    });
    const reason = await new Promise<string>((resolve) =>
      socket.on('disconnect', (r) => resolve(r)),
    );
    expect(reason).toBe('io server disconnect');
  });

  it('reports the worker and queue health', async () => {
    const workers = await request(api.http)
      .get('/api/v1/workers')
      .set(auth(tenant.token))
      .expect(200);
    const mine = workers.body.data.find((w: { id: string }) => w.id === worker.id);
    expect(mine).toMatchObject({ status: 'ONLINE', queueIds: [tenant.queueId] });

    const queue = await request(api.http)
      .get(`/api/v1/queues/${tenant.queueId}`)
      .set(auth(tenant.token))
      .expect(200);
    expect(queue.body.data.status).toBe('active');
    expect(queue.body.data.stats.workersOnline).toBeGreaterThanOrEqual(1);
  });
});
