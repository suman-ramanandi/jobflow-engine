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

/**
 * Workers with no organization are shared infrastructure. Every tenant sees them, but only
 * as capacity: who runs them and how busy other tenants keep them is not theirs to see.
 */
function visibleTo(principal: Principal): Prisma.WorkerWhereInput {
  return { OR: [{ organizationId: principal.organizationId }, { organizationId: null }] };
}

type WorkerView = Omit<Worker, 'hostname' | 'pid' | 'processedCount' | 'failedCount'> & {
  shared: boolean;
  hostname: string | null;
  pid: number | null;
  processedCount: number | null;
  failedCount: number | null;
};

function withUtilization(w: WorkerView) {
  return { ...w, utilization: w.concurrency ? w.activeJobs / w.concurrency : 0 };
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
    const shared = workers.filter((w) => !w.organizationId);
    const [own, activeByWorker] = await Promise.all([
      this.ownQueueIds(principal, workers),
      this.ownActiveJobs(
        principal,
        shared.map((w) => w.id),
      ),
    ]);
    return workers.map((w) => withUtilization(this.redact(w, own, activeByWorker.get(w.id) ?? 0)));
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

    const own = await this.ownQueueIds(principal, [worker]);
    return {
      ...withUtilization(this.redact(worker, own, currentJobs.length)),
      currentJobs,
      recentExecutions,
    };
  }

  private redact(worker: Worker, own: Set<string>, ownActive: number): WorkerView {
    if (worker.organizationId) return { ...worker, shared: false };
    return {
      ...worker,
      shared: true,
      name: 'Shared worker',
      hostname: null,
      pid: null,
      queueIds: worker.queueIds.filter((id) => own.has(id)),
      activeJobs: ownActive,
      processedCount: null,
      failedCount: null,
      cpuPercent: null,
      memoryRssMb: null,
    };
  }

  private async ownActiveJobs(principal: Principal, workerIds: string[]) {
    if (!workerIds.length) return new Map<string, number>();
    const rows = await this.prisma.job.groupBy({
      by: ['workerId'],
      where: {
        organizationId: principal.organizationId,
        status: 'ACTIVE',
        workerId: { in: workerIds },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.workerId!, r._count._all]));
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
