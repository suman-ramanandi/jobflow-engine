import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import type { UserPrincipal } from '../common/auth/principal';
import { PrismaService } from '../infra/prisma.service';
import { ApiKeysService } from '../modules/applications/api-keys.service';
import { ApplicationsService } from '../modules/applications/applications.service';
import { AuthService } from '../modules/auth/auth.service';
import { QueuesService } from '../modules/queues/queues.service';
import { SchedulesService } from '../modules/schedules/schedules.service';

/**
 * Creates a demo account with an application, the three example queues, an API key
 * and a nightly report schedule. Goes through the services so audit logs, broker
 * limits and schedule triggers are set up exactly as they would be from the API.
 *
 *   DEMO_EMAIL=demo@jobflow.local DEMO_PASSWORD=... node dist/scripts/seed-demo.js
 */
async function main() {
  const email = process.env.DEMO_EMAIL ?? 'demo@jobflow.local';
  const password = process.env.DEMO_PASSWORD;
  if (!password || password.length < 10) {
    throw new Error('Set DEMO_PASSWORD (at least 10 characters) for the demo account');
  }

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const prisma = app.get(PrismaService);
    if (await prisma.user.findUnique({ where: { email } })) {
      console.log(`${email} already exists, nothing to do`);
      return;
    }

    const session = await app
      .get(AuthService)
      .register({ email, password, name: 'Demo User', organizationName: 'Demo' }, {});
    const me = await prisma.user.findUniqueOrThrow({ where: { email } });
    const principal: UserPrincipal = {
      kind: 'user',
      userId: me.id,
      organizationId: session.organizationId,
      role: 'OWNER',
    };

    const application = await app
      .get(ApplicationsService)
      .create(principal, { name: 'Demo shop', description: 'Example handlers from /examples' });
    const queues = app.get(QueuesService);
    await queues.create(principal, {
      applicationId: application.id,
      name: 'email',
      concurrency: 20,
      defaultMaxAttempts: 5,
    });
    await queues.create(principal, {
      applicationId: application.id,
      name: 'images',
      concurrency: 4,
      defaultTimeoutMs: 120_000,
    });
    const reports = await queues.create(principal, {
      applicationId: application.id,
      name: 'reports',
      concurrency: 1,
    });
    await app.get(SchedulesService).create(principal, {
      queueId: reports.id,
      name: 'nightly',
      jobName: 'daily-report',
      cronExpression: '0 2 * * *',
      timezone: 'UTC',
      payload: { windowHours: 24 },
    });
    const key = await app.get(ApiKeysService).create(principal, application.id, 'demo');

    console.log(`Demo account: ${email}`);
    console.log(`Application id: ${application.id}`);
    console.log(`API key (shown once): ${key.key}`);
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
