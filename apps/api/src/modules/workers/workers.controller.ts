import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { WorkerStatus, type Prisma, type Worker } from '@jobflow/db';
import { IsEnum, IsOptional } from 'class-validator';
import { CurrentPrincipal } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { UuidParam } from '../../common/http/uuid.pipe';
import { PrismaService } from '../../infra/prisma.service';

class ListWorkersQuery {
  @ApiPropertyOptional({ enum: WorkerStatus })
  @IsOptional()
  @IsEnum(WorkerStatus)
  status?: WorkerStatus;
}

/** Workers with no organization are shared infrastructure and visible to every tenant. */
function visibleTo(principal: Principal): Prisma.WorkerWhereInput {
  return { OR: [{ organizationId: principal.organizationId }, { organizationId: null }] };
}

@ApiTags('workers')
@ApiBearerAuth()
@Controller('workers')
export class WorkersController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal, @Query() query: ListWorkersQuery) {
    const workers = await this.prisma.worker.findMany({
      where: { ...visibleTo(principal), ...(query.status && { status: query.status }) },
      orderBy: [{ status: 'asc' }, { lastHeartbeatAt: 'desc' }],
      take: 500,
    });
    const own = await this.ownQueueIds(principal, workers);
    return workers.map((w) => ({
      ...this.redact(w, own),
      utilization: w.concurrency ? w.activeJobs / w.concurrency : 0,
    }));
  }

  @Get(':id')
  async get(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    const worker = await this.prisma.worker.findFirst({ where: { ...visibleTo(principal), id } });
    if (!worker) throw new NotFoundException('Worker not found');

    // A shared worker also runs other tenants' jobs; only show this tenant's.
    const [currentJobs, recentExecutions] = await Promise.all([
      this.prisma.job.findMany({
        where: { organizationId: principal.organizationId, workerId: id, status: 'ACTIVE' },
        select: {
          id: true,
          name: true,
          queueId: true,
          startedAt: true,
          attempts: true,
          queue: { select: { name: true } },
        },
        orderBy: { startedAt: 'asc' },
      }),
      this.prisma.jobExecution.findMany({
        where: { organizationId: principal.organizationId, workerId: id },
        orderBy: { startedAt: 'desc' },
        take: 25,
        include: { job: { select: { name: true, queueId: true } } },
      }),
    ]);

    return {
      ...this.redact(worker, await this.ownQueueIds(principal, [worker])),
      utilization: worker.concurrency ? worker.activeJobs / worker.concurrency : 0,
      currentJobs,
      recentExecutions,
    };
  }

  /** A shared worker's queue list names other tenants' queues; keep only the caller's. */
  private redact(worker: Worker, own: Set<string>): Worker {
    if (worker.organizationId) return worker;
    return { ...worker, queueIds: worker.queueIds.filter((id) => own.has(id)) };
  }

  private async ownQueueIds(principal: Principal, workers: Worker[]): Promise<Set<string>> {
    if (workers.every((w) => w.organizationId)) return new Set();
    const queues = await this.prisma.queue.findMany({
      where: { organizationId: principal.organizationId },
      select: { id: true },
    });
    return new Set(queues.map((q) => q.id));
  }
}
