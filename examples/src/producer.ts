import { JobFlowClient } from '@jobflow/sdk';
import type { ThumbnailPayload } from './handlers/image';
import type { WelcomeEmailPayload } from './handlers/email';

type Jobs = {
  'send-welcome-email': WelcomeEmailPayload;
  'generate-thumbnails': ThumbnailPayload;
  'daily-report': { windowHours?: number };
};

/**
 * Creates the example queues and a few jobs. Needs JOBFLOW_URL, JOBFLOW_API_KEY and
 * JOBFLOW_APPLICATION_ID in the environment.
 */
async function main(): Promise<void> {
  const client = new JobFlowClient<Jobs>();
  const applicationId = process.env.JOBFLOW_APPLICATION_ID;
  if (!applicationId) throw new Error('Set JOBFLOW_APPLICATION_ID');

  await client.queues.ensure(applicationId, 'email', { concurrency: 20, defaultMaxAttempts: 5 });
  await client.queues.ensure(applicationId, 'images', {
    concurrency: 4,
    defaultTimeoutMs: 120_000,
  });
  const reports = await client.queues.ensure(applicationId, 'reports', { concurrency: 1 });

  const email = await client.jobs.create({
    queue: 'email',
    name: 'send-welcome-email',
    payload: { email: 'new.user@example.com', name: 'New User' },
    options: { attempts: 3, backoff: 'exponential' },
  });
  console.log('email job', email.id);

  const thumbs = await client.jobs.create({
    queue: 'images',
    name: 'generate-thumbnails',
    payload: {
      url: process.env.SAMPLE_IMAGE_URL ?? 'https://picsum.photos/1200/800',
      widths: [128, 640],
    },
  });
  console.log('thumbnail job', thumbs.id);

  const existing = (await client.schedules.list(reports.id)).find((s) => s.name === 'nightly');
  if (!existing) {
    const schedule = await client.schedules.create({
      queueId: reports.id,
      name: 'nightly',
      jobName: 'daily-report',
      cronExpression: '0 2 * * *',
      timezone: process.env.REPORT_TIMEZONE ?? 'UTC',
    });
    console.log('report schedule', schedule.id, 'next run', schedule.nextRunAt);
  }

  const done = await client.jobs.waitFor(email.id, { timeoutMs: 30_000 });
  console.log('email job finished as', done.status);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
