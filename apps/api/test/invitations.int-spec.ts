import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { MailerService, type Mail } from '../src/infra/mailer.service';
import { PrismaService } from '../src/infra/prisma.service';
import {
  auth,
  createTenant,
  joinAs,
  register,
  startApp,
  type Tenant,
  type TestApp,
} from './helpers';

describe('organization invitations', () => {
  let t: TestApp;
  let owner: Tenant;
  let prisma: PrismaService;
  const sent: Mail[] = [];

  beforeAll(async () => {
    t = await startApp();
    prisma = t.app.get(PrismaService);
    const mailer = t.app.get(MailerService, { strict: false });
    jest.spyOn(mailer, 'send').mockImplementation(async (mail) => {
      sent.push(mail);
      return true;
    });
    owner = await createTenant(t.http);
  });
  afterAll(() => t.close());

  const invite = (token: string, email: string, role = 'DEVELOPER') =>
    request(t.http)
      .post('/api/v1/organizations/current/invitations')
      .set(auth(token))
      .send({ email, role });
  const tokenOf = (link: string) => link.split('/invite/')[1];
  const accept = (userToken: string, token: string) =>
    request(t.http).post(`/api/v1/invitations/${token}/accept`).set(auth(userToken));

  it('emails a single-use link that adds the invitee with the given role', async () => {
    const invitee = await register(t.http);
    const res = await invite(owner.token, invitee.email.toUpperCase()).expect(201);
    expect(res.body.data).toMatchObject({
      email: invitee.email,
      role: 'DEVELOPER',
      emailSent: true,
    });
    expect(res.body.data).not.toHaveProperty('tokenHash');
    const token = tokenOf(res.body.data.link);

    const mail = sent.at(-1)!;
    expect(mail.to).toBe(invitee.email);
    expect(mail.text).toContain(res.body.data.link);

    const preview = await request(t.http).get(`/api/v1/invitations/${token}`).expect(200);
    expect(preview.body.data).toMatchObject({ email: invitee.email, role: 'DEVELOPER' });

    const accepted = await accept(invitee.token, token).expect(200);
    expect(accepted.body.data).toEqual({ organizationId: owner.organizationId, role: 'DEVELOPER' });
    await request(t.http)
      .post('/api/v1/auth/switch-organization')
      .set(auth(invitee.token))
      .send({ organizationId: owner.organizationId })
      .expect(200);

    // Used once, gone for good.
    await accept(invitee.token, token).expect(404);
    await request(t.http).get(`/api/v1/invitations/${token}`).expect(404);
  });

  it('refuses an invitation that has expired', async () => {
    const invitee = await register(t.http);
    const res = await invite(owner.token, invitee.email).expect(201);
    await prisma.invitation.update({
      where: { id: res.body.data.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await accept(invitee.token, tokenOf(res.body.data.link)).expect(404);
  });

  it('refuses a revoked invitation, and only its own organization can revoke it', async () => {
    const email = `revoked-${randomUUID()}@example.com`;
    const res = await invite(owner.token, email).expect(201);
    const other = await createTenant(t.http);

    await request(t.http)
      .delete(`/api/v1/organizations/current/invitations/${res.body.data.id}`)
      .set(auth(other.token))
      .expect(404);
    await request(t.http)
      .get(`/api/v1/invitations/${tokenOf(res.body.data.link)}`)
      .expect(200);

    await request(t.http)
      .delete(`/api/v1/organizations/current/invitations/${res.body.data.id}`)
      .set(auth(owner.token))
      .expect(204);
    await request(t.http)
      .get(`/api/v1/invitations/${tokenOf(res.body.data.link)}`)
      .expect(404);
  });

  it('replaces a pending invitation when the same address is invited again', async () => {
    const email = `twice-${randomUUID()}@example.com`;
    const first = await invite(owner.token, email).expect(201);
    const second = await invite(owner.token, email, 'VIEWER').expect(201);

    await request(t.http)
      .get(`/api/v1/invitations/${tokenOf(first.body.data.link)}`)
      .expect(404);
    const pending = await request(t.http)
      .get('/api/v1/organizations/current/invitations')
      .set(auth(owner.token))
      .expect(200);
    const mine = (pending.body.data as { id: string; email: string }[]).filter(
      (i) => i.email === email,
    );
    expect(mine.map((i) => i.id)).toEqual([second.body.data.id]);
  });

  it('does not let someone else use a forwarded link', async () => {
    const invitee = await register(t.http);
    const stranger = await register(t.http);
    const res = await invite(owner.token, invitee.email).expect(201);
    const token = tokenOf(res.body.data.link);

    await accept(stranger.token, token).expect(403);
    // The rightful invitee can still use it afterwards.
    await accept(invitee.token, token).expect(200);
  });

  it('accepts an invitation once even when both requests arrive together', async () => {
    const invitee = await register(t.http);
    const res = await invite(owner.token, invitee.email).expect(201);
    const token = tokenOf(res.body.data.link);

    const results = await Promise.all([accept(invitee.token, token), accept(invitee.token, token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
    expect(
      await prisma.organizationMember.count({
        where: { organizationId: owner.organizationId, user: { email: invitee.email } },
      }),
    ).toBe(1);
  });

  it('enforces who may invite whom', async () => {
    const viewer = await joinAs(t.http, owner.token, owner.organizationId, 'VIEWER');
    const admin = await joinAs(t.http, owner.token, owner.organizationId, 'ADMIN');
    const someone = `x-${randomUUID()}@example.com`;

    await invite(viewer.token, someone).expect(403);
    await invite(admin.token, someone, 'OWNER').expect(403);
    await invite(admin.token, someone, 'ADMIN').expect(201);
    await invite(owner.token, viewer.email).expect(409);
    await request(t.http)
      .get('/api/v1/organizations/current/invitations')
      .set(auth(viewer.token))
      .expect(403);
    await request(t.http)
      .get('/api/v1/organizations/current/invitations')
      .set(auth(owner.apiKey))
      .expect(403);
  });

  it('treats malformed and unknown tokens the same way', async () => {
    const a = await request(t.http).get('/api/v1/invitations/not-a-token').expect(404);
    const b = await request(t.http)
      .get(`/api/v1/invitations/${'A'.repeat(43)}`)
      .expect(404);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('still returns the link when the email could not be sent', async () => {
    const mailer = t.app.get(MailerService, { strict: false });
    jest.spyOn(mailer, 'send').mockResolvedValueOnce(false);
    const res = await invite(owner.token, `nomail-${randomUUID()}@example.com`).expect(201);
    expect(res.body.data.emailSent).toBe(false);
    expect(tokenOf(res.body.data.link)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
