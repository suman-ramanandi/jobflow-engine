import { asTenant, createPrismaClient, currentTenant, withTenantIsolation } from '@jobflow/db';
import request from 'supertest';
import { JobsService } from '../src/modules/jobs/jobs.service';
import { PrismaService } from '../src/infra/prisma.service';
import { auth, createTenant, startApp, type Tenant, type TestApp } from './helpers';

describe('row-level security', () => {
  let t: TestApp;
  let a: Tenant;
  let b: Tenant;
  let jobOfA: string;
  let jobOfB: string;
  // One connection, so the "nothing leaks" checks really reuse the tenant's connection.
  const owner = createPrismaClient(withConnectionLimit(process.env.DATABASE_URL!, 1));
  const db = withTenantIsolation(owner);

  const submit = async (tenant: Tenant) => {
    const res = await request(t.http)
      .post('/api/v1/jobs')
      .set(auth(tenant.apiKey))
      .send({ queue: 'default', name: 'noop', payload: {} })
      .expect(201);
    return res.body.data.id as string;
  };

  beforeAll(async () => {
    t = await startApp();
    a = await createTenant(t.http);
    b = await createTenant(t.http);
    jobOfA = await submit(a);
    jobOfB = await submit(b);
  });
  afterAll(async () => {
    await owner.$disconnect();
    await t.close();
  });

  it("hides other organizations' rows from a query with no tenant filter", async () => {
    const jobs = await asTenant(a.organizationId, () => db.job.findMany({ select: { id: true } }));
    expect(jobs.map((j) => j.id)).toEqual([jobOfA]);

    const theirs = await asTenant(a.organizationId, () =>
      db.job.findUnique({ where: { id: jobOfB } }),
    );
    expect(theirs).toBeNull();
    const counts = await asTenant(a.organizationId, () =>
      Promise.all([db.queue.count(), db.application.count(), db.apiKey.count()]),
    );
    expect(counts).toEqual([1, 1, 1]);
  });

  it('applies inside interactive transactions too', async () => {
    const seen = await asTenant(b.organizationId, () =>
      db.$transaction(async (tx) => {
        const touched = await tx.job.updateMany({ data: { priority: 7 } });
        const ids = await tx.job.findMany({ select: { id: true } });
        return { touched: touched.count, ids: ids.map((j) => j.id) };
      }),
    );
    expect(seen).toEqual({ touched: 1, ids: [jobOfB] });
    const untouched = await owner.job.findUniqueOrThrow({ where: { id: jobOfA } });
    expect(untouched.priority).not.toBe(7);
  });

  it('refuses to write rows into another organization', async () => {
    await expect(
      asTenant(a.organizationId, () =>
        db.application.create({
          data: { organizationId: b.organizationId, name: 'Sneaky', slug: 'sneaky' },
        }),
      ),
    ).rejects.toThrow(/row-level security/);

    const moved = await asTenant(a.organizationId, () =>
      db.job.updateMany({ where: { id: jobOfB }, data: { priority: 9 } }),
    );
    expect(moved.count).toBe(0);
  });

  it('fails closed when the role is switched without an organization', async () => {
    const rows = await owner.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('role', 'jobflow_tenant', true)`;
      return tx.job.count();
    });
    expect(rows).toBe(0);
  });

  it('leaves nothing behind on the pooled connection', async () => {
    await asTenant(a.organizationId, () => db.job.count());
    const [state] = await owner.$queryRaw<{ role: string; org: string | null }[]>`
      SELECT current_user AS role, current_setting('jobflow.organization_id', true) AS org`;
    expect(state.role).not.toBe('jobflow_tenant');
    expect(state.org || null).toBeNull();
    expect(await owner.job.count({ where: { id: { in: [jobOfA, jobOfB] } } })).toBe(2);
  });

  it('runs API requests in the caller organization', async () => {
    const jobs = t.app.get(JobsService);
    const spy = jest
      .spyOn(jobs, 'get')
      .mockImplementation(async () => ({ tenant: currentTenant() }) as never);
    try {
      const res = await request(t.http)
        .get(`/api/v1/jobs/${jobOfA}`)
        .set(auth(a.token))
        .expect(200);
      expect(res.body.data).toEqual({ tenant: a.organizationId });
    } finally {
      spy.mockRestore();
    }
    // And the injected client is the isolating one.
    const visible = await asTenant(b.organizationId, () =>
      t.app.get(PrismaService).job.findMany({ select: { id: true } }),
    );
    expect(visible.map((j) => j.id)).toEqual([jobOfB]);
  });
});

function withConnectionLimit(url: string, limit: number): string {
  const parsed = new URL(url);
  parsed.searchParams.set('connection_limit', String(limit));
  return parsed.toString();
}
