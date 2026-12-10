import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jobflow/db';
import { annotateSpan, BullQueueRegistry, submitJob } from '@jobflow/shared';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { keysetWhere, toPage } from '../../common/http/page';
import { PrismaService } from '../../infra/prisma.service';
import { QueuesService } from '../queues/queues.service';
import type { CreateJobDto, ListJobsQuery } from './jobs.dto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** List rows leave out payload, result and stack traces; the detail view has them. */
export const jobSummarySelect = {
  id: true,
  organizationId: true,
  applicationId: true,
  queueId: true,
  scheduleId: true,
  replayOfId: true,
  name: true,
  status: true,
  priority: true,
  attempts: true,
  maxAttempts: true,
  timeoutMs: true,
  scheduledFor: true,
  errorMessage: true,
  workerId: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  failedAt: true,
  cancelledAt: true,
  durationMs: true,
  deadLetteredAt: true,
  deadLetterReason: true,
  queue: { select: { name: true } },
} satisfies Prisma.JobSelect;

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: BullQueueRegistry,
    private readonly queues: QueuesService,
  ) {}

  async submit(principal: Principal, dto: CreateJobDto, headerKey?: string) {
    // The body field is checked by its DTO; the header has to meet the same rules.
    if (headerKey !== undefined && (headerKey.length === 0 || headerKey.length > 255)) {
      throw new BadRequestException('Idempotency-Key must be 1 to 255 characters');
    }
    const queue = await this.queues.resolve(principal, dto);
    const result = await submitJob(this.prisma, this.registry, {
      queue,
      name: dto.name,
      payload: dto.payload as Prisma.InputJsonObject,
      idempotencyKey: dto.idempotencyKey ?? headerKey,
      options: dto.options,
    });
    // Lets a trace backend find the request that created a job by its id.
    annotateSpan({ 'jobflow.job.id': result.job.id, 'jobflow.job.created': result.created });
    return result;
  }

  async list(principal: Principal, query: ListJobsQuery) {
    const filters: Prisma.JobWhereInput[] = [
      keysetWhere<Prisma.JobWhereInput>(query.cursor, query.order),
    ];
    if (query.search) {
      filters.push(
        UUID_PATTERN.test(query.search)
          ? { id: query.search }
          : { name: { contains: query.search, mode: 'insensitive' } },
      );
    }

    const where: Prisma.JobWhereInput = {
      ...tenantScope(principal),
      ...(query.status?.length && { status: { in: query.status } }),
      ...(query.queueId && { queueId: query.queueId }),
      ...(query.applicationId &&
        !tenantScope(principal).applicationId && { applicationId: query.applicationId }),
      ...(query.scheduleId && { scheduleId: query.scheduleId }),
      ...(query.name && { name: query.name }),
      ...((query.createdFrom || query.createdTo) && {
        createdAt: { gte: query.createdFrom, lte: query.createdTo },
      }),
      AND: filters,
    };

    const rows = await this.prisma.job.findMany({
      where,
      select: jobSummarySelect,
      orderBy: [{ createdAt: query.order }, { id: query.order }],
      take: query.limit + 1,
    });
    return toPage(rows, query.limit);
  }

  async get(principal: Principal, id: string) {
    const job = await this.prisma.job.findFirst({
      where: { ...tenantScope(principal), id },
      include: {
        queue: { select: { id: true, name: true } },
        application: { select: { id: true, name: true } },
        executions: { orderBy: { startedAt: 'asc' } },
        events: { orderBy: { createdAt: 'asc' }, take: 200 },
      },
    });
    if (!job) throw new NotFoundException('Job not found');

    const { events, ...rest } = job;
    return { ...rest, events: events.map((e) => ({ ...e, id: e.id.toString() })) };
  }
}
