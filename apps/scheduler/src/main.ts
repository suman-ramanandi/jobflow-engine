import { Queue, Worker } from 'bullmq';
import { createPrismaClient } from '@jobflow/db';
import {
  BULL_PREFIX,
  BullQueueRegistry,
  createRedis,
  MAINTENANCE_QUEUE,
  SCHEDULES_QUEUE,
  ScheduleSync,
  type ScheduleTick,
} from '@jobflow/shared';
import { createServer } from 'node:http';
import pino from 'pino';
import { loadSchedulerConfig } from './config';
import { Maintenance, MAINTENANCE_TASKS, type MaintenanceTask } from './maintenance';
import { ScheduleRunner } from './schedule-runner';

async function main(): Promise<void> {
  const config = loadSchedulerConfig();
  const log = pino({ level: config.LOG_LEVEL, base: { service: 'jobflow-scheduler' } });
  const prisma = createPrismaClient(config.DATABASE_URL, 'jobflow-scheduler');
  const redis = createRedis(config.REDIS_URL, { blocking: true, name: 'jobflow-scheduler' });
  redis.on('error', (err) => log.warn({ err: err.message }, 'Redis connection error'));

  const registry = new BullQueueRegistry(redis);
  const scheduleSync = new ScheduleSync(redis);
  const runner = new ScheduleRunner(prisma, registry, log);
  const maintenance = new Maintenance(prisma, registry, scheduleSync, config, log);

  // Every instance upserts the same scheduler ids, so running several is safe:
  // BullMQ keeps one scheduler per id and hands each tick to exactly one worker.
  const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, { connection: redis, prefix: BULL_PREFIX });
  for (const [task, every] of Object.entries(MAINTENANCE_TASKS)) {
    await maintenanceQueue.upsertJobScheduler(
      task,
      { every },
      { name: task, opts: { removeOnComplete: 50, removeOnFail: 50 } },
    );
  }

  const tickWorker = new Worker<ScheduleTick>(SCHEDULES_QUEUE, (job) => runner.fire(job), {
    connection: redis,
    prefix: BULL_PREFIX,
    concurrency: 10,
  });
  const maintenanceWorker = new Worker(
    MAINTENANCE_QUEUE,
    (job) => maintenance.run(job.name as MaintenanceTask),
    {
      connection: redis,
      prefix: BULL_PREFIX,
      concurrency: 2,
    },
  );
  for (const worker of [tickWorker, maintenanceWorker]) {
    worker.on('failed', (job, err) =>
      log.error({ err, job: job?.name, data: job?.data }, 'Scheduler task failed'),
    );
    worker.on('error', (err) => log.warn({ err: err.message }, 'Scheduler worker error'));
  }

  await maintenance.syncSchedules();
  log.info('Scheduler running');

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      const healthy = redis.status === 'ready' && tickWorker.isRunning();
      res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: healthy ? 'ok' : 'unhealthy', redis: redis.status }));
      return;
    }
    res.writeHead(404).end();
  });
  if (config.SCHEDULER_HTTP_PORT > 0) server.listen(config.SCHEDULER_HTTP_PORT);

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'Shutting down scheduler');
    server.close();
    await Promise.all([tickWorker.close(), maintenanceWorker.close()]);
    await Promise.all([maintenanceQueue.close(), scheduleSync.close(), registry.close()]);
    redis.disconnect();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
