import request from 'supertest';
import { PrismaService } from '../src/infra/prisma.service';
import { register, startApp, type TestApp } from './helpers';

const refreshCookie = (res: request.Response) =>
  ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .find((c) => c.startsWith('jf_refresh='))!
    .split(';')[0];

const refresh = (t: TestApp, cookie: string, userAgent = 'tab') =>
  request(t.http).post('/api/v1/auth/refresh').set('Cookie', cookie).set('User-Agent', userAgent);

describe('refresh from two tabs at once', () => {
  let t: TestApp;
  beforeAll(async () => (t = await startApp()));
  afterAll(() => t.close());

  async function signedIn() {
    const { res } = await register(t.http);
    // Rotate once so the token in hand was issued to our user agent.
    const first = await refresh(t, refreshCookie(res)).expect(200);
    return refreshCookie(first);
  }

  it('keeps both tabs signed in when they refresh with the same token together', async () => {
    const cookie = await signedIn();
    const [a, b] = await Promise.all([refresh(t, cookie), refresh(t, cookie)]);
    expect([a.status, b.status]).toEqual([200, 200]);

    // Each tab's new token keeps working.
    await refresh(t, refreshCookie(a)).expect(200);
    await refresh(t, refreshCookie(b)).expect(200);
  });

  it('still treats a replay from another browser as theft', async () => {
    const cookie = await signedIn();
    const rotated = await refresh(t, cookie).expect(200);

    await refresh(t, cookie, 'somebody else').expect(401);
    await refresh(t, refreshCookie(rotated)).expect(401);
  });

  it('still treats a late replay as theft', async () => {
    const cookie = await signedIn();
    const rotated = await refresh(t, cookie).expect(200);
    await t.app.get(PrismaService).refreshToken.updateMany({
      where: { revokedAt: { gt: new Date(Date.now() - 30_000) } },
      data: { revokedAt: new Date(Date.now() - 60_000) },
    });

    await refresh(t, cookie).expect(401);
    await refresh(t, refreshCookie(rotated)).expect(401);
  });
});
