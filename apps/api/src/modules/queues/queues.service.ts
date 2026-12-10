import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, Queue } from '@jobflow/db';
import { BullQueueRegistry, recordEvent } from '@jobflow/shared';
import { AuditService } from '../../common/audit/audit.service';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { PrismaService } from '../../infra/prisma.service';
import { QueueHealthService } from './queue-health.service';
import type { CreateQueueDto, ListQueuesQuery, UpdateQueueDto } from './queues.dto';

@Injectable()
export class QueuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: BullQueueRegistry,
    private readonly audit: AuditService,
    private readonly health: QueueHealthService,
  ) {}

  async list(principal: Principal, query: ListQueuesQuery) {
    const queues = await this.prisma.queue.findMany({
      where: {
        ...tenantScope(principal),
        ...(query.applicationId && { applicationId: query.applicationId }),
      },
      include: { application: { select: { id: true, name: true, slug: true } } },
      orderBy: [{ applicationId: 'asc' }, { name: 'asc' }],
    });
    const stats = await this.health.statsFor(
      principal.organizationId,
      queues.map((q) => q.id),
    );
    return queues.map((queue) => {
      const s = stats.get(queue.id)!;
      return { ...queue, stats: s, ...this.health.assess(queue, s) };
    });
  }

  async get(principal: Principal, id: string) {
    const queue = await this.prisma.queue.findFirst({
      where: { ...tenantScope(principal), id },
      include: { application: { select: { id: true, name: true, slug: true } } },
    });
    if (!queue) throw new NotFoundException('Queue not found');

    const stats = (await this.health.statsFor(principal.organizationId, [id])).get(id)!;
    const live = await this.registry
      .get(id)
      .getJobCounts('waiting', 'active', 'delayed', 'prioritized', 'paused');
    return { ...queue, stats, broker: live, ...this.health.assess(queue, stats) };
  }

  /** Resolve a queue for job submission, by id or by name within an application. */
  async resolve(
    principal: Principal,
    ref: { queueId?: string; queue?: string; applicationId?: string },
  ) {
    const scope = tenantScope(principal);
    let queue: Queue | null = null;
    if (ref.queueId) {
      queue = await this.prisma.queue.findFirst({ where: { ...scope, id: ref.queueId } });
    } else if (ref.queue) {
      const applicationId = scope.applicationId ?? ref.applicationId;
      if (!applicationId) {
        throw new BadRequestException(
          'applicationId is required when referring to a queue by name',
        );
      }
      queue = await this.prisma.queue.findFirst({
        where: { organizationId: scope.organizationId, applicationId, name: ref.queue },
      });
    } else {
      throw new BadRequestException('Provide queueId or queue');
    }
    if (!queue) throw new NotFoundException('Queue not found');
    return queue;
  }

  async create(principal: Principal, dto: CreateQueueDto) {
    const scope = tenantScope(principal);
    if (scope.applicationId && scope.applicationId !== dto.applicationId) {
      throw new NotFoundException('Application not found');
    }
    const app = await this.prisma.application.findFirst({
      where: { id: dto.applicationId, organizationId: principal.organizationId },
    });
    if (!app) throw new NotFoundException('Application not found');
    validateConfig(dto);

    const clash = await this.prisma.queue.findUnique({
      where: { applicationId_name: { applicationId: dto.applicationId, name: dto.name } },
    });
    if (clash)
      throw new ConflictException(`Queue "${dto.name}" already exists in this application`);

    const queue = await this.prisma.$transaction(async (tx) => {
      const queue = await tx.queue.create({
        data: { ...dto, organizationId: principal.organizationId },
      });
      await this.audit.record(
        principal,
        {
          action: 'queue.created',
          resourceType: 'queue',
          resourceId: queue.id,
          metadata: { name: queue.name },
        },
        tx,
      );
      return queue;
    });
    await this.applyBrokerLimits(queue);
    return queue;
  }

  async update(principal: Principal, id: string, dto: UpdateQueueDto) {
    const current = await this.findOwned(principal, id);
    validateConfig({ ...current, ...dto });

    const queue = await this.prisma.$transaction(async (tx) => {
      const queue = await tx.queue.update({ where: { id }, data: dto });
      await this.audit.record(
        principal,
        {
          action: 'queue.updated',
          resourceType: 'queue',
          resourceId: id,
          metadata: dto as Prisma.InputJsonObject,
        },
        tx,
      );
      return queue;
    });
    await this.applyBrokerLimits(queue);
    return queue;
  }

  async pause(principal: Principal, id: string) {
    return this.setPaused(principal, id, true);
  }

  async resume(principal: Principal, id: string) {
    return this.setPaused(principal, id, false);
  }

  /**
   * Deleting a queue removes its jobs and history. Running jobs would race the
   * delete, so the queue must be drained of active work first.
   */
  async remove(principal: Principal, id: string): Promise<void> {
    const queue = await this.findOwned(principal, id);
    const active = await this.prisma.job.count({ where: { queueId: id, status: 'ACTIVE' } });
    if (active > 0) {
      throw new ConflictException(
        `${active} job(s) are still running; pause the queue and retry once they finish`,
      );
    }

    await this.registry.get(id).pause();
    await this.prisma.$transaction(async (tx) => {
      await tx.queue.delete({ where: { id } });
      await this.audit.record(
        principal,
        {
          action: 'queue.deleted',
          resourceType: 'queue',
          resourceId: id,
          metadata: { name: queue.name },
        },
        tx,
      );
    });
    await this.registry.drop(id);
  }

  private async setPaused(principal: Principal, id: string, paused: boolean) {
    await this.findOwned(principal, id);
    const queue = await this.prisma.$transaction(async (tx) => {
      const queue = await tx.queue.update({ where: { id }, data: { isPaused: paused } });
      await recordEvent(tx, {
        type: paused ? 'queue.paused' : 'queue.resumed',
        organizationId: queue.organizationId,
        queueId: queue.id,
        data: { queueId: queue.id, applicationId: queue.applicationId, name: queue.name },
      });
      await this.audit.record(
        principal,
        {
          action: paused ? 'queue.paused' : 'queue.resumed',
          resourceType: 'queue',
          resourceId: id,
        },
        tx,
      );
      return queue;
    });

    // BullMQ's pause is global: every worker on the queue stops taking new jobs.
    const bull = this.registry.get(id);
    if (paused) await bull.pause();
    else await bull.resume();
    return queue;
  }

  private async findOwned(principal: Principal, id: string): Promise<Queue> {
    const queue = await this.prisma.queue.findFirst({ where: { ...tenantScope(principal), id } });
    if (!queue) throw new NotFoundException('Queue not found');
    return queue;
  }

  /** Concurrency and rate limits live in Redis so they apply across all workers. */
  private async applyBrokerLimits(queue: Queue): Promise<void> {
    const bull = this.registry.get(queue.id);
    await bull.setGlobalConcurrency(queue.concurrency);
    if (queue.rateLimitMax && queue.rateLimitDurationMs) {
      await bull.setGlobalRateLimit(queue.rateLimitMax, queue.rateLimitDurationMs);
    } else {
      await bull.removeGlobalRateLimit();
    }
    if (queue.isPaused) await bull.pause();
  }
}

type LimitConfig = Pick<
  Partial<Queue>,
  | 'rateLimitMax'
  | 'rateLimitDurationMs'
  | 'backoffType'
  | 'backoffCustomDelaysMs'
  | 'backoffDelayMs'
  | 'backoffMaxDelayMs'
>;

function validateConfig(config: LimitConfig): void {
  const hasMax = config.rateLimitMax != null;
  const hasDuration = config.rateLimitDurationMs != null;
  if (hasMax !== hasDuration) {
    throw new BadRequestException('rateLimitMax and rateLimitDurationMs must be set together');
  }
  if (config.backoffType === 'CUSTOM' && !config.backoffCustomDelaysMs?.length) {
    throw new BadRequestException('CUSTOM backoff needs backoffCustomDelaysMs');
  }
  if (
    config.backoffDelayMs !== undefined &&
    config.backoffMaxDelayMs !== undefined &&
    config.backoffMaxDelayMs < config.backoffDelayMs
  ) {
    throw new BadRequestException('backoffMaxDelayMs must be at least backoffDelayMs');
  }
}
