import request from 'supertest';
import { PrismaService } from '../src/infra/prisma.service';
import { auth, register, startApp, type TestApp } from './helpers';

function refreshCookie(res: request.Response): string {
  const cookies = res.headers['set-cookie'] as unknown as string[];
  const cookie = cookies.find((c) => c.startsWith('jf_refresh='));
  if (!cookie) throw new Error('no refresh cookie');
  return cookie.split(';')[0];
}

describe('auth', () => {
  let t: TestApp;
  beforeAll(async () => (t = await startApp()));
  afterAll(() => t.close());

  it('registers a user with an owned organization', async () => {
    const { token, res } = await register(t.http, { name: 'Grace' });
    expect(res.body.data).toMatchObject({ tokenType: 'Bearer', role: 'OWNER' });
    const cookie = res.headers['set-cookie'] as unknown as string[];
    expect(cookie.join()).toMatch(/HttpOnly/);
    expect(cookie.join()).toMatch(/SameSite=Strict/);

    const me = await request(t.http).get('/api/v1/auth/me').set(auth(token)).expect(200);
    expect(me.body.data.user.name).toBe('Grace');
    expect(me.body.data.organizations).toHaveLength(1);
    expect(me.body.data.user).not.toHaveProperty('passwordHash');
  });

  it('rejects duplicate emails and weak passwords', async () => {
    const { email } = await register(t.http);
    await request(t.http)
      .post('/api/v1/auth/register')
      .send({ email: email.toUpperCase(), password: 'correct-horse-battery', name: 'Dup' })
      .expect(409);
    const weak = await request(t.http)
      .post('/api/v1/auth/register')
      .send({ email: 'weak@example.com', password: 'short', name: 'Weak' })
      .expect(400);
    expect(weak.body.error.code).toBe('validation_failed');
  });

  it('logs in and rejects a wrong password with the same message as an unknown email', async () => {
    const { email } = await register(t.http);
    await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email, password: 'correct-horse-battery' })
      .expect(200);
    const wrong = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email, password: 'nope-nope-nope' })
      .expect(401);
    const unknown = await request(t.http)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'nope-nope-nope' })
      .expect(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });

  it('rotates refresh tokens and revokes the family when an old one is reused', async () => {
    const { res } = await register(t.http);
    const first = refreshCookie(res);

    const rotated = await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', first)
      .expect(200);
    const second = refreshCookie(rotated);
    expect(second).not.toBe(first);

    // Replaying the first token after the short race window looks like theft: it fails
    // and kills the newer token too.
    await t.app.get(PrismaService).refreshToken.updateMany({
      where: { revokedAt: { not: null }, replacedById: { not: null } },
      data: { revokedAt: new Date(Date.now() - 60_000) },
    });
    await request(t.http).post('/api/v1/auth/refresh').set('Cookie', first).expect(401);
    await request(t.http).post('/api/v1/auth/refresh').set('Cookie', second).expect(401);
  });

  it('refuses refresh from a foreign origin', async () => {
    const { res } = await register(t.http);
    await request(t.http)
      .post('/api/v1/auth/refresh')
      .set('Cookie', refreshCookie(res))
      .set('Origin', 'https://evil.example')
      .expect(403);
  });

  it('invalidates the refresh token on logout', async () => {
    const { res } = await register(t.http);
    const cookie = refreshCookie(res);
    await request(t.http).post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    await request(t.http).post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
  });

  it('requires a valid token on protected routes', async () => {
    await request(t.http).get('/api/v1/applications').expect(401);
    await request(t.http).get('/api/v1/applications').set(auth('not-a-jwt')).expect(401);
  });

  it('keeps public health endpoints open and tags responses with a request id', async () => {
    const res = await request(t.http)
      .get('/api/v1/health')
      .set('X-Request-Id', 'trace-123')
      .expect(200);
    expect(res.headers['x-request-id']).toBe('trace-123');
    await request(t.http).get('/api/v1/ready').expect(200);
  });
});
