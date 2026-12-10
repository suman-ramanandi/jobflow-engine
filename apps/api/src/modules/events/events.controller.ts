import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@jobflow/db';
import { EVENT_TYPES } from '@jobflow/shared';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { AllowApiKey, CurrentPrincipal } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { Page } from '../../common/http/page';
import { CursorQuery } from '../../common/http/pagination.dto';
import { PrismaService } from '../../infra/prisma.service';

class ListEventsQuery extends CursorQuery {
  @ApiPropertyOptional({
    description: 'Comma-separated event types',
    example: 'job.failed,job.retrying',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',').map((v) => v.trim()) : value,
  )
  @IsIn(EVENT_TYPES as unknown as string[], { each: true })
  type?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  jobId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  queueId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  workerId?: string;
}

@ApiTags('events')
@ApiBearerAuth()
@AllowApiKey()
@Controller('events')
export class EventsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@CurrentPrincipal() principal: Principal, @Query() query: ListEventsQuery) {
    let cursor: bigint | undefined;
    if (query.cursor) {
      if (!/^\d+$/.test(query.cursor)) throw new BadRequestException('Invalid cursor');
      cursor = BigInt(query.cursor);
    }

    const where: Prisma.JobEventWhereInput = {
      organizationId: principal.organizationId,
      ...(principal.kind === 'apiKey' && { job: { applicationId: principal.applicationId } }),
      ...(query.type?.length && { type: { in: query.type } }),
      ...(query.jobId && { jobId: query.jobId }),
      ...(query.queueId && { queueId: query.queueId }),
      ...(query.workerId && { workerId: query.workerId }),
      ...(cursor !== undefined && { id: query.order === 'desc' ? { lt: cursor } : { gt: cursor } }),
    };
    const rows = await this.prisma.jobEvent.findMany({
      where,
      orderBy: { id: query.order },
      take: query.limit + 1,
    });

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((e) => ({ ...e, id: e.id.toString() }));
    return new Page(items, {
      limit: query.limit,
      nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
    });
  }
}
