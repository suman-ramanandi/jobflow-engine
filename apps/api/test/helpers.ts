import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createApp } from '../src/bootstrap';

export interface TestApp {
  app: INestApplication;
  http: App;
  close(): Promise<void>;
}

export async function startApp(): Promise<TestApp> {
  const app = await createApp({ logger: false });
  await app.init();
  return { app, http: app.getHttpServer() as App, close: () => app.close() };
}

export interface Tenant {
  token: string;
  organizationId: string;
  applicationId: string;
  queueId: string;
  apiKey: string;
  email: string;
}

export function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

export async function register(http: App, overrides: { email?: string; name?: string } = {}) {
  const email = overrides.email ?? `user-${randomUUID()}@example.com`;
  const res = await request(http)
    .post('/api/v1/auth/register')
    .send({ email, password: 'correct-horse-battery', name: overrides.name ?? 'Test User' })
    .expect(201);
  return {
    email,
    token: res.body.data.accessToken as string,
    organizationId: res.body.data.organizationId as string,
    res,
  };
}

/** Adds a fresh user to the owner's organization and returns a token scoped to it. */
export async function joinAs(http: App, ownerToken: string, organizationId: string, role: string) {
  const user = await register(http);
  const added = await request(http)
    .post('/api/v1/organizations/current/members')
    .set(auth(ownerToken))
    .send({ email: user.email, role })
    .expect(201);
  const login = await request(http)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: 'correct-horse-battery' })
    .expect(200);
  const switched = await request(http)
    .post('/api/v1/auth/switch-organization')
    .set(auth(login.body.data.accessToken))
    .send({ organizationId })
    .expect(200);
  return {
    email: user.email,
    memberId: added.body.data.id as string,
    token: switched.body.data.accessToken as string,
  };
}

/** A registered user with one application, one queue and an API key. */
export async function createTenant(
  http: App,
  queueConfig: Record<string, unknown> = {},
): Promise<Tenant> {
  const { email, token, organizationId } = await register(http);
  const app = await request(http)
    .post('/api/v1/applications')
    .set(auth(token))
    .send({ name: 'Test app' })
    .expect(201);
  const applicationId = app.body.data.id as string;
  const queue = await request(http)
    .post('/api/v1/queues')
    .set(auth(token))
    .send({ applicationId, name: 'default', ...queueConfig })
    .expect(201);
  const key = await request(http)
    .post(`/api/v1/applications/${applicationId}/api-keys`)
    .set(auth(token))
    .send({ name: 'test' })
    .expect(201);
  return {
    token,
    organizationId,
    applicationId,
    queueId: queue.body.data.id,
    apiKey: key.body.data.key,
    email,
  };
}

export async function eventually<T>(
  fn: () => Promise<T>,
  check: (value: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  do {
    last = await fn();
    if (check(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < deadline);
  throw new Error(`Condition not met within ${timeoutMs}ms; last value: ${JSON.stringify(last)}`);
}
