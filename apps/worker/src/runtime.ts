import { Worker as BullWorker, type ConnectionOptions } from 'bullmq';
import { createPrismaClient, type PrismaClient } from '@jobflow/db';
import {
  BACKOFF_STRATEGY,
  BULL_PREFIX,
  bullQueueName,
  CANCEL_CHANNEL,
  createRedis,
  type BullJobData,
  type Redis,
} from '@jobflow/shared';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import pino, { type Logger } from 'pino';
import type { WorkerConfig } from './config';
import { WorkerMetrics } from './metrics';
import { JobProcessor, RetryableJobError } from './processor';
import { WorkerRegistry, type WorkerSnapshot } from './registry';
import type { HandlerMap } from './types';

const VERSION = '0.1.0';

interface Subscription {
  worker: BullWorker<BullJobData>;
  name: string;
}

export interface JobFlowWorkerOptions {
  config: WorkerConfig;
  handlers: HandlerMap;
  logger?: Logger;
  prisma?: PrismaClient;
}

export class JobFlowWorker {
  readonly id = randomUUID();
  readonly log: Logger;
  private readonly config: WorkerConfig;
  private readonly prisma: PrismaClient;
  private readonly ownsPrisma: boolean;
  private readonly redis: Redis;
  private readonly subscriber: Redis;
  private readonly processor: JobProcessor;
  private readonly registry: WorkerRegistry;
  private readonly metrics = new WorkerMetrics();
  private readonly subscriptions = new Map<string, Subscription>();
  private status: 'starting' | 'online' | 'draining' | 'stopped' = 'starting';
  private heartbeatTimer?: NodeJS.Timeout;
  private refreshTimer?: NodeJS.Timeout;
  private http?: Server;
  private lastHeartbeatOk = false;
  private stopping?: Promise<void>;

  constructor(options: JobFlowWorkerOptions) {
    this.config = options.config;
    this.log = (options.logger ?? defaultLogger(options.config.LOG_LEVEL)).child({
      workerId: this.id,
    });
    this.prisma =
      options.prisma ?? createPrismaClient(options.config.DATABASE_URL, 'jobflow-worker');
    this.ownsPrisma = !options.prisma;
    this.redis = createRedis(options.config.REDIS_URL, {
      blocking: true,
      name: `jobflow-worker-${this.id}`,
    });
    this.subscriber = createRedis(options.config.REDIS_URL, {
      name: `jobflow-worker-cancel-${this.id}`,
    });
    this.processor = new JobProcessor({
      prisma: this.prisma,
      handlers: options.handlers,
      workerId: this.id,
      log: this.log,
      metrics: this.metrics,
    });
    this.registry = new WorkerRegistry(
      this.prisma,
      this.id,
      options.config.name,
      options.config.WORKER_ORGANIZATION_ID ?? null,
      VERSION,
    );

    for (const conn of [this.redis, this.subscriber]) {
      conn.on('error', (err) => this.log.warn({ err: err.message }, 'Redis connection error'));
      conn.on('reconnecting', () => this.log.info('Reconnecting to Redis'));
    }
  }

  async start(): Promise<void> {
    await this.registry.register(this.snapshot());
    await this.refreshQueues();
    this.status = 'online';

    await this.subscriber.subscribe(CANCEL_CHANNEL);
    this.subscriber.on('message', (_channel, message) => {
      try {
        const { jobId } = JSON.parse(message) as { jobId?: string };
        if (jobId && this.processor.cancel(jobId))
          this.log.info({ jobId }, 'Cancelling running job');
      } catch {
        this.log.warn('Ignoring malformed cancel message');
      }
    });

    this.heartbeatTimer = setInterval(() => void this.heartbeat(), this.config.WORKER_HEARTBEAT_MS);
    this.refreshTimer = setInterval(() => {
      this.refreshQueues().catch((err) => this.log.warn({ err }, 'Queue refresh failed'));
    }, this.config.WORKER_QUEUE_REFRESH_MS);
    await this.heartbeat();

    if (this.config.WORKER_HTTP_PORT > 0) await this.startHttp();
    this.log.info(
      { name: this.config.name, queues: [...this.subscriptions.values()].map((s) => s.name) },
      'Worker online',
    );
  }

  /**
   * Stop taking new jobs, give running ones up to the shutdown timeout to finish, then
   * leave. Anything still running when the timeout hits keeps its BullMQ lock until it
   * expires, after which another worker picks it up as stalled. That path doesn't use
   * up one of the job's attempts.
   */
  stop(reason = 'shutdown'): Promise<void> {
    this.stopping ??= this.doStop(reason);
    return this.stopping;
  }

  private async doStop(reason: string): Promise<void> {
    this.status = 'draining';
    clearInterval(this.refreshTimer);
    this.log.info({ reason, active: this.processor.running.size }, 'Draining worker');
    await this.heartbeat();

    const closing = Promise.all([...this.subscriptions.values()].map((s) => s.worker.close()));
    const timedOut = await Promise.race([
      closing.then(() => false),
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(true), this.config.WORKER_SHUTDOWN_TIMEOUT_MS).unref(),
      ),
    ]);
    if (timedOut) {
      this.log.warn(
        { active: this.processor.running.size },
        'Shutdown timeout reached; leaving remaining jobs to stall recovery',
      );
      await Promise.all([...this.subscriptions.values()].map((s) => s.worker.close(true)));
    }

    clearInterval(this.heartbeatTimer);
    this.status = 'stopped';
    await this.registry
      .deregister(this.snapshot(), reason)
      .catch((err) => this.log.warn({ err }, 'Could not deregister worker'));
    this.http?.close();
    this.subscriber.disconnect();
    this.redis.disconnect();
    if (this.ownsPrisma) await this.prisma.$disconnect();
    this.log.info('Worker stopped');
  }

  private async refreshQueues(): Promise<void> {
    if (this.status === 'draining' || this.status === 'stopped') return;
    const filter = this.config.WORKER_QUEUES;
    const queues = await this.prisma.queue.findMany({
      where: {
        ...(filter.length && { id: { in: filter } }),
        ...(this.config.WORKER_ORGANIZATION_ID && {
          organizationId: this.config.WORKER_ORGANIZATION_ID,
        }),
      },
      select: { id: true, name: true },
    });

    const wanted = new Set(queues.map((q) => q.id));
    for (const queue of queues) {
      if (!this.subscriptions.has(queue.id)) this.subscribe(queue.id, queue.name);
    }
    for (const [id, sub] of this.subscriptions) {
      if (!wanted.has(id)) {
        this.subscriptions.delete(id);
        await sub.worker.close();
        this.log.info({ queue: sub.name }, 'Unsubscribed from deleted queue');
      }
    }
  }

  private subscribe(queueId: string, name: string): void {
    const connection: ConnectionOptions = this.redis;
    const worker = new BullWorker<BullJobData>(
      bullQueueName(queueId),
      (job, token) => this.processor.process(job, token, name),
      {
        connection,
        prefix: BULL_PREFIX,
        concurrency: this.config.WORKER_CONCURRENCY,
        lockDuration: this.config.WORKER_LOCK_DURATION_MS,
        maxStalledCount: this.config.WORKER_MAX_STALLED_COUNT,
        stalledInterval: this.config.WORKER_STALLED_INTERVAL_MS,
        settings: {
          backoffStrategy: (attemptsMade, type, err) => {
            if (type !== BACKOFF_STRATEGY) return 0;
            if (err instanceof RetryableJobError) return err.retryDelayMs;
            // Failures that never reached our processor (e.g. a lost lock) use a plain default.
            return Math.min(1000 * 2 ** Math.max(0, attemptsMade - 1), 60_000);
          },
        },
      },
    );

    worker.on('error', (err) =>
      this.log.warn({ err: err.message, queue: name }, 'Queue worker error'),
    );
    worker.on('stalled', (jobId) => {
      this.log.warn({ jobId, queue: name }, 'Job stalled; it will be retried');
      this.processor
        .onStalled(jobId)
        .catch((err) => this.log.error({ err, jobId }, 'Failed to record stall'));
    });
    worker.on('failed', (job, err) => {
      if (!job?.id) return;
      this.processor
        .onBrokerFailure(job.id, err)
        .catch((e) => this.log.error({ err: e }, 'Failed to record failure'));
    });

    this.subscriptions.set(queueId, { worker, name });
    this.log.info({ queue: name, queueId }, 'Subscribed to queue');
  }

  private snapshot(): WorkerSnapshot {
    return {
      status:
        this.status === 'draining' ? 'DRAINING' : this.status === 'stopped' ? 'OFFLINE' : 'ONLINE',
      queueIds: [...this.subscriptions.keys()],
      // Concurrency applies per queue, so total capacity grows with subscriptions.
      concurrency: this.config.WORKER_CONCURRENCY * Math.max(1, this.subscriptions.size),
      activeJobs: this.processor.running.size,
      processedCount: this.processor.processed,
      failedCount: this.processor.failed,
    };
  }

  private async heartbeat(): Promise<void> {
    try {
      await this.registry.heartbeat(this.snapshot());
      this.lastHeartbeatOk = true;
    } catch (err) {
      this.lastHeartbeatOk = false;
      this.log.warn({ err }, 'Heartbeat failed');
    }
  }

  private startHttp(): Promise<void> {
    this.http = createServer((req, res) => {
      if (req.url === '/metrics') {
        this.metrics.registry
          .metrics()
          .then((body) => {
            res.writeHead(200, { 'Content-Type': this.metrics.registry.contentType });
            res.end(body);
          })
          .catch(() => res.writeHead(500).end());
        return;
      }
      if (req.url === '/health' || req.url === '/ready') {
        const redisUp = this.redis.status === 'ready';
        const healthy = this.status === 'online' && redisUp && this.lastHeartbeatOk;
        res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: healthy ? 'ok' : 'unhealthy',
            workerId: this.id,
            state: this.status,
            redis: this.redis.status,
            database: this.lastHeartbeatOk ? 'up' : 'unknown',
            activeJobs: this.processor.running.size,
            queues: [...this.subscriptions.values()].map((s) => s.name),
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    return new Promise((resolve) => this.http!.listen(this.config.WORKER_HTTP_PORT, resolve));
  }
}

function defaultLogger(level: string): Logger {
  return pino({
    level,
    base: { service: 'jobflow-worker' },
    redact: {
      paths: ['*.password', '*.token', '*.apiKey', '*.secret', 'payload'],
      censor: '[redacted]',
    },
  });
}
