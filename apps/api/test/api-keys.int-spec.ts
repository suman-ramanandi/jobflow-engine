import request from 'supertest';
import { auth, createTenant, joinAs, startApp, type Tenant, type TestApp } from './helpers';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('API keys', () => {
  let t: TestApp;
  let owner: Tenant;

  beforeAll(async () => {
    t = await startApp();
    owner = await createTenant(t.http);
  });
  afterAll(() => t.close());

  const keysPath = () => `/api/v1/applications/${owner.applicationId}/api-keys`;
  const useKey = (key: string) => request(t.http).get('/api/v1/queues').set(auth(key));

  async function newKey(body: Record<string, unknown> = {}) {
    const res = await request(t.http)
      .post(keysPath())
      .set(auth(owner.token))
      .send({ name: 'ci', ...body })
      .expect(201);
    return res.body.data as { id: string; key: string };
  }

  async function rotate(id: string, gracePeriodSeconds: number) {
    const res = await request(t.http)
      .post(`${keysPath()}/${id}/rotate`)
      .set(auth(owner.token))
      .send({ gracePeriodSeconds })
      .expect(201);
    return res.body.data as { id: string; key: string };
  }

  it('retires the old key at once when rotated without a grace period', async () => {
    const old = await newKey();
    const replacement = await rotate(old.id, 0);

    await useKey(old.key).expect(401);
    await useKey(replacement.key).expect(200);
  });

  it('keeps the old key working only for the grace period', async () => {
    const old = await newKey();
    const replacement = await rotate(old.id, 1);

    await useKey(old.key).expect(200);
    await useKey(replacement.key).expect(200);
    await sleep(1_200);
    await useKey(old.key).expect(401);
    await useKey(replacement.key).expect(200);
  });

  it('rejects a key after its expiry', async () => {
    const key = await newKey({ expiresAt: new Date(Date.now() + 1_000).toISOString() });
    await useKey(key.key).expect(200);
    await sleep(1_200);
    await useKey(key.key).expect(401);
  });

  it('gives the same answer for a wrong secret as for an unknown key', async () => {
    const key = await newKey();
    const [, prefix, secret] = key.key.split('_');
    const tampered = `jf_${prefix}_${secret.slice(0, -2)}${secret.endsWith('AA') ? 'BB' : 'AA'}`;
    const unknown = `jf_${'0'.repeat(prefix.length)}_${secret}`;

    const a = await useKey(tampered).expect(401);
    const b = await useKey(unknown).expect(401);
    expect(a.body.error.message).toBe(b.body.error.message);
    await useKey('jf_nonsense').expect(401);
  });

  it('never returns the secret again after creation', async () => {
    const key = await newKey();
    const list = await request(t.http).get(keysPath()).set(auth(owner.token)).expect(200);
    const listed = (list.body.data as { id: string }[]).find((k) => k.id === key.id);
    expect(listed).toBeDefined();
    expect(JSON.stringify(listed)).not.toContain(key.key.split('_')[2]);
  });

  it('does not let viewers create or rotate keys', async () => {
    const key = await newKey();
    const viewer = await joinAs(t.http, owner.token, owner.organizationId, 'VIEWER');
    await request(t.http)
      .post(`${keysPath()}/${key.id}/rotate`)
      .set(auth(viewer.token))
      .send({ gracePeriodSeconds: 0 })
      .expect(403);
    await request(t.http)
      .post(keysPath())
      .set(auth(viewer.token))
      .send({ name: 'sneaky' })
      .expect(403);
  });

  it('cannot manage keys with a key', async () => {
    const key = await newKey();
    await request(t.http).get(keysPath()).set(auth(key.key)).expect(403);
  });
});
