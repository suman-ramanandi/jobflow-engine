import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@jobflow/db';
import { AllowApiKey, CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import { tenantScope, type Principal } from '../../common/auth/principal';
import { keysetWhere, toPage } from '../../common/http/page';
import { UuidParam } from '../../common/http/uuid.pipe';
import { PrismaService } from '../../infra/prisma.service';
import { JobActionsService } from '../jobs/job-actions.service';
import { jobSummarySelect } from '../jobs/jobs.service';
import { DeadLetterBulkRetryDto, ListDeadLetterQuery } from './dead-letter.dto';

/**
 * The dead letter queue is a view over jobs that exhausted their attempts or failed
 * permanently: they keep their row, history and payload, flagged with deadLetteredAt.
 */
@ApiTags('dead-letter')
@ApiBearerAuth()
@AllowApiKey()
@Controller('dead-letter')
export class DeadLetterController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly actions: JobActionsService,
  ) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal, @Query() query: ListDeadLetterQuery) {
    const where: Prisma.JobWhereInput = {
      ...tenantScope(principal),
      status: 'FAILED',
      deadLetteredAt: { not: null },
      ...(query.queueId && { queueId: query.queueId }),
      ...(query.applicationId &&
        !tenantScope(principal).applicationId && { applicationId: query.applicationId }),
      ...(query.reason && { deadLetterReason: query.reason }),
      AND: [
        keysetWhere<Prisma.JobWhereInput>(query.cursor, query.order, 'deadLetteredAt'),
        query.search
          ? {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { errorMessage: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    };
    const rows = await this.prisma.job.findMany({
      where,
      select: jobSummarySelect,
      orderBy: [{ deadLetteredAt: query.order }, { id: query.order }],
      take: query.limit + 1,
    });
    return toPage(rows, query.limit, 'deadLetteredAt');
  }

  @Get('reasons')
  async reasons(@CurrentPrincipal() principal: Principal) {
    const rows = await this.prisma.job.groupBy({
      by: ['deadLetterReason'],
      where: { ...tenantScope(principal), status: 'FAILED', deadLetteredAt: { not: null } },
      _count: { _all: true },
    });
    return rows.map((r) => ({ reason: r.deadLetterReason, count: r._count._all }));
  }

  @Post(':id/retry')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  async retry(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    const inDlq = await this.prisma.job.count({
      where: { ...tenantScope(principal), id, deadLetteredAt: { not: null } },
    });
    if (!inDlq) throw new NotFoundException('Job is not in the dead letter queue');
    return this.actions.retry(principal, id);
  }

  @Post('bulk-retry')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  bulkRetry(@CurrentPrincipal() principal: Principal, @Body() dto: DeadLetterBulkRetryDto) {
    return this.actions.retryMany(
      principal,
      {
        deadLetteredAt: { not: null },
        ...(dto.jobIds && { id: { in: dto.jobIds } }),
        ...(dto.queueId && { queueId: dto.queueId }),
      },
      dto.limit,
    );
  }
}
