import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { EVENTS_CHANNEL, type EventType, type PublishedEvent, type Redis } from '@jobflow/shared';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaService } from '../../infra/prisma.service';
import { REDIS } from '../../infra/redis.module';

interface OutboxRow {
  id: bigint;
  organizationId: string | null;
  type: string;
  payload: unknown;
  createdAt: Date;
}

// Arbitrary but fixed: identifies the relay's advisory lock across all API instances.
const RELAY_LOCK_KEY = 7_301_442;
const BATCH_SIZE = 500;
const IDLE_DELAY_MS = 200;
const ERROR_DELAY_MS = 2000;

/**
 * Publishes committed outbox rows to Redis pub/sub. Only one API instance relays at a
 * time (advisory lock), which keeps events in commit order. Delivery to subscribers is
 * at-least-once: a crash between publish and the publishedAt update re-sends a batch,
 * so clients should dedupe on event id.
 */
@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private running = false;
  private loop?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.OUTBOX_RELAY_DISABLED === 'true') return;
    this.running = true;
    this.loop = this.run();
  }

  async onModuleDestroy(): Promise<void> {
    this.running = false;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const published = await this.relayBatch();
        if (published < BATCH_SIZE) await sleep(IDLE_DELAY_MS);
      } catch (err) {
        this.logger.warn({ err }, 'Outbox relay failed; retrying');
        await sleep(ERROR_DELAY_MS);
      }
    }
  }

  async relayBatch(): Promise<number> {
    return this.prisma.$transaction(
      async (tx) => {
        const [{ locked }] = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${RELAY_LOCK_KEY}) AS locked`;
        if (!locked) return 0;

        const rows = await tx.$queryRaw<OutboxRow[]>`
          SELECT id, "organizationId", type, payload, "createdAt"
          FROM "OutboxEvent"
          WHERE "publishedAt" IS NULL
          ORDER BY id
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED`;
        if (rows.length === 0) return 0;

        const pipeline = this.redis.pipeline();
        for (const row of rows) {
          const event: PublishedEvent = {
            id: row.id.toString(),
            type: row.type as EventType,
            organizationId: row.organizationId,
            occurredAt: row.createdAt.toISOString(),
            data: row.payload as PublishedEvent['data'],
          };
          pipeline.publish(EVENTS_CHANNEL, JSON.stringify(event));
        }
        const results = await pipeline.exec();
        const failed = results?.find(([err]) => err);
        if (failed) throw failed[0];

        await tx.outboxEvent.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { publishedAt: new Date() },
        });
        return rows.length;
      },
      { timeout: 15_000 },
    );
  }
}
