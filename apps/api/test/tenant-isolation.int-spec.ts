import { PrismaService } from '../src/infra/prisma.service';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { auth, createTenant, register, startApp, type Tenant, type TestApp } from './helpers';

describe('tenant isolation and roles', () => {
  let t: TestApp;
  let alice: Tenant;
  let bob: Tenant;
  let aliceJobId: string;
  let aliceScheduleId: string;

  beforeAll(async () => {
    t = await startApp();
    alice = await createTenant(t.http);
    bob = await createTenant(t.http);
    const job = await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(alice.apiKey))
      .send({ queue: 'default', name: 'secret-job', payload: { secret: 'alice' } })
      .expect(201);
    aliceJobId = job.body.data.id;
    const schedule = await request(t.http)
      .post('/api/v1/schedules')
      .set(auth(alice.token))
      .send({ queueId: alice.queueId, name: 'nightly', jobName: 'x', cronExpression: '0 3 * * *' })
      .expect(201);
    aliceScheduleId = schedule.body.data.id;
  });
  afterAll(() => t.close());

  it.each([
    ['GET', () => `/api/v1/applications/${alice.applicationId}`],
    ['PATCH', () => `/api/v1/applications/${alice.applicationId}`],
    ['DELETE', () => `/api/v1/applications/${alice.applicationId}`],
    ['GET', () => `/api/v1/applications/${alice.applicationId}/api-keys`],
    ['GET', () => `/api/v1/queues/${alice.queueId}`],
    ['PATCH', () => `/api/v1/queues/${alice.queueId}`],
    ['POST', () => `/api/v1/queues/${alice.queueId}/pause`],
    ['GET', () => `/api/v1/jobs/${aliceJobId}`],
    ['POST', () => `/api/v1/jobs/${aliceJobId}/cancel`],
    ['DELETE', () => `/api/v1/jobs/${aliceJobId}`],
    ['GET', () => `/api/v1/schedules/${aliceScheduleId}`],
    ['DELETE', () => `/api/v1/schedules/${aliceScheduleId}`],
  ])('%s %s from another organization is a 404', async (method, path) => {
    const req = request(t.http)[method.toLowerCase() as 'get'](path()).set(auth(bob.token));
    await (method === 'PATCH' ? req.send({ description: 'hijacked' }) : req).expect(404);
  });

  it('does not leak other tenants in list endpoints', async () => {
    const jobs = await request(t.http).get('/api/v1/jobs').set(auth(bob.token)).expect(200);
    expect(jobs.body.data.map((j: { id: string }) => j.id)).not.toContain(aliceJobId);
    const search = await request(t.http)
      .get(`/api/v1/jobs?search=${aliceJobId}`)
      .set(auth(bob.token))
      .expect(200);
    expect(search.body.data).toHaveLength(0);
    const apps = await request(t.http).get('/api/v1/applications').set(auth(bob.token)).expect(200);
    expect(apps.body.data.map((a: { id: string }) => a.id)).toEqual([bob.applicationId]);
    const events = await request(t.http)
      .get(`/api/v1/events?jobId=${aliceJobId}`)
      .set(auth(bob.token))
      .expect(200);
    expect(events.body.data).toHaveLength(0);
  });

  it('will not submit jobs to another tenant queue', async () => {
    await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(bob.apiKey))
      .send({ queueId: alice.queueId, name: 'x', payload: {} })
      .expect(404);
    await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(bob.token))
      .send({ queue: 'default', applicationId: alice.applicationId, name: 'x', payload: {} })
      .expect(404);
  });

  it('limits an API key to its own application within the same organization', async () => {
    const other = await request(t.http)
      .post('/api/v1/applications')
      .set(auth(alice.token))
      .send({ name: 'Other' })
      .expect(201);
    const otherQueue = await request(t.http)
      .post('/api/v1/queues')
      .set(auth(alice.token))
      .send({ applicationId: other.body.data.id, name: 'private' })
      .expect(201);

    await request(t.http)
      .get(`/api/v1/queues/${otherQueue.body.data.id}`)
      .set(auth(alice.apiKey))
      .expect(404);
    const list = await request(t.http).get('/api/v1/queues').set(auth(alice.apiKey)).expect(200);
    expect(list.body.data.map((q: { id: string }) => q.id)).toEqual([alice.queueId]);
  });

  it('keeps API keys off user-management endpoints', async () => {
    await request(t.http).get('/api/v1/applications').set(auth(alice.apiKey)).expect(403);
    await request(t.http)
      .get('/api/v1/organizations/current/members')
      .set(auth(alice.apiKey))
      .expect(403);
  });

  it('stops working once the key is revoked', async () => {
    const created = await request(t.http)
      .post(`/api/v1/applications/${alice.applicationId}/api-keys`)
      .set(auth(alice.token))
      .send({ name: 'temp' })
      .expect(201);
    await request(t.http).get('/api/v1/queues').set(auth(created.body.data.key)).expect(200);
    await request(t.http)
      .delete(`/api/v1/applications/${alice.applicationId}/api-keys/${created.body.data.id}`)
      .set(auth(alice.token))
      .expect(204);
    await request(t.http).get('/api/v1/queues').set(auth(created.body.data.key)).expect(401);
  });

  it('enforces roles', async () => {
    const viewer = await register(t.http);
    const dev = await register(t.http);
    for (const [user, role] of [
      [viewer, 'VIEWER'],
      [dev, 'DEVELOPER'],
    ] as const) {
      await request(t.http)
        .post('/api/v1/organizations/current/members')
        .set(auth(alice.token))
        .send({ email: user.email, role })
        .expect(201);
    }
    const asMember = async (email: string) => {
      const login = await request(t.http)
        .post('/api/v1/auth/login')
        .send({ email, password: 'correct-horse-battery' })
        .expect(200);
      const switched = await request(t.http)
        .post('/api/v1/auth/switch-organization')
        .set(auth(login.body.data.accessToken))
        .send({ organizationId: alice.organizationId })
        .expect(200);
      return switched.body.data.accessToken as string;
    };
    const viewerToken = await asMember(viewer.email);
    const devToken = await asMember(dev.email);

    await request(t.http).get(`/api/v1/queues/${alice.queueId}`).set(auth(viewerToken)).expect(200);
    await request(t.http)
      .post(`/api/v1/queues/${alice.queueId}/pause`)
      .set(auth(viewerToken))
      .expect(403);
    await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(viewerToken))
      .send({ queueId: alice.queueId, name: 'x', payload: {} })
      .expect(403);

    await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(devToken))
      .send({ queueId: alice.queueId, name: 'x', payload: {} })
      .expect(201);
    await request(t.http)
      .delete(`/api/v1/applications/${alice.applicationId}`)
      .set(auth(devToken))
      .expect(403);
    await request(t.http)
      .post('/api/v1/organizations/current/members')
      .set(auth(devToken))
      .send({ email: viewer.email, role: 'ADMIN' })
      .expect(403);
  });

  it('applies a demotion or removal to tokens that were issued before it', async () => {
    const member = await register(t.http);
    const added = await request(t.http)
      .post('/api/v1/organizations/current/members')
      .set(auth(alice.token))
      .send({ email: member.email, role: 'DEVELOPER' })
      .expect(201);
    const memberId = added.body.data.id as string;
    const login = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: member.email, password: 'correct-horse-battery' })
      .expect(200);
    const switched = await request(t.http)
      .post('/api/v1/auth/switch-organization')
      .set(auth(login.body.data.accessToken))
      .send({ organizationId: alice.organizationId })
      .expect(200);
    const token = switched.body.data.accessToken as string;
    const submit = () =>
      request(t.http)
        .post('/api/v1/jobs')
        .set(auth(token))
        .send({ queueId: alice.queueId, name: 'x', payload: {} });

    await submit().expect(201);

    await request(t.http)
      .patch(`/api/v1/organizations/current/members/${memberId}`)
      .set(auth(alice.token))
      .send({ role: 'VIEWER' })
      .expect(200);
    await submit().expect(403);

    await request(t.http)
      .delete(`/api/v1/organizations/current/members/${memberId}`)
      .set(auth(alice.token))
      .expect(204);
    await request(t.http).get(`/api/v1/queues/${alice.queueId}`).set(auth(token)).expect(401);
  });

  it('keeps one owner when two owners demote each other at the same time', async () => {
    const owner = await createTenant(t.http);
    const second = await register(t.http);
    await request(t.http)
      .post('/api/v1/organizations/current/members')
      .set(auth(owner.token))
      .send({ email: second.email, role: 'OWNER' })
      .expect(201);
    const login = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: second.email, password: 'correct-horse-battery' })
      .expect(200);
    const secondToken = (
      await request(t.http)
        .post('/api/v1/auth/switch-organization')
        .set(auth(login.body.data.accessToken))
        .send({ organizationId: owner.organizationId })
        .expect(200)
    ).body.data.accessToken as string;
    const members = await request(t.http)
      .get('/api/v1/organizations/current/members')
      .set(auth(owner.token))
      .expect(200);
    const idOf = (email: string) =>
      (members.body.data as { id: string; user: { email: string } }[]).find(
        (m) => m.user.email === email,
      )!.id;

    const results = await Promise.all([
      request(t.http)
        .patch(`/api/v1/organizations/current/members/${idOf(second.email)}`)
        .set(auth(owner.token))
        .send({ role: 'ADMIN' }),
      request(t.http)
        .patch(`/api/v1/organizations/current/members/${idOf(owner.email)}`)
        .set(auth(secondToken))
        .send({ role: 'ADMIN' }),
    ]);

    // The loser is refused either as the last owner (400) or, if it was already demoted
    // when its request came in, for lacking the role (403).
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect([400, 403]).toContain(statuses.find((s) => s !== 200));
    const after = await request(t.http)
      .get('/api/v1/organizations/current/members')
      .set(auth(results[0].status === 200 ? owner.token : secondToken))
      .expect(200);
    const owners = (after.body.data as { role: string }[]).filter((m) => m.role === 'OWNER');
    expect(owners).toHaveLength(1);
  });

  it('shows a shared worker only as anonymous capacity', async () => {
    const prisma = t.app.get(PrismaService);
    const worker = await prisma.worker.create({
      data: {
        id: randomUUID(),
        name: 'ops-box-7',
        hostname: 'ip-10-0-3-17',
        pid: 4242,
        version: 'test',
        status: 'ONLINE',
        queueIds: [alice.queueId, bob.queueId],
        concurrency: 4,
        activeJobs: 3,
        processedCount: 900,
        failedCount: 12,
        cpuPercent: 80,
        memoryRssMb: 300,
      },
    });
    try {
      const list = await request(t.http).get('/api/v1/workers').set(auth(bob.token)).expect(200);
      const listed = (list.body.data as Record<string, unknown>[]).find((w) => w.id === worker.id);
      const one = await request(t.http)
        .get(`/api/v1/workers/${worker.id}`)
        .set(auth(bob.token))
        .expect(200);

      for (const view of [listed, one.body.data]) {
        expect(view).toMatchObject({
          shared: true,
          name: 'Shared worker',
          hostname: null,
          pid: null,
          queueIds: [bob.queueId],
          concurrency: 4,
          activeJobs: 0,
          utilization: 0,
          processedCount: null,
          failedCount: null,
          cpuPercent: null,
          memoryRssMb: null,
        });
        expect(JSON.stringify(view)).not.toMatch(/ops-box-7|ip-10-0-3-17|4242/);
      }

      const overview = await request(t.http)
        .get('/api/v1/metrics?range=7d')
        .set(auth(bob.token))
        .expect(200);
      const items = overview.body.data.workers.items as Record<string, unknown>[];
      expect(items.find((w) => w.id === worker.id)).toMatchObject({
        name: 'Shared worker',
        activeJobs: 0,
        cpuPercent: null,
        memoryRssMb: null,
      });
      expect(JSON.stringify(items)).not.toMatch(/ops-box-7/);
    } finally {
      await prisma.worker.delete({ where: { id: worker.id } });
    }
  });

  it('will not switch into an organization the user does not belong to', async () => {
    await request(t.http)
      .post('/api/v1/auth/switch-organization')
      .set(auth(bob.token))
      .send({ organizationId: alice.organizationId })
      .expect(403);
  });

  it('records audit entries for sensitive changes', async () => {
    const logs = await request(t.http)
      .get('/api/v1/organizations/current/audit-logs')
      .set(auth(alice.token))
      .expect(200);
    const actions = logs.body.data.map((l: { action: string }) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'api_key.created',
        'api_key.revoked',
        'queue.created',
        'member.added',
      ]),
    );
  });
});
