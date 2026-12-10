import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowApiKey, CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { UuidParam } from '../../common/http/uuid.pipe';
import { ChangePriorityDto, CreateJobDto, ListJobsQuery, RetryFailedDto } from './jobs.dto';
import { JobActionsService } from './job-actions.service';
import { JobsService } from './jobs.service';

@ApiTags('jobs')
@ApiBearerAuth()
@AllowApiKey()
@Controller('jobs')
export class JobsController {
  constructor(
    private readonly jobs: JobsService,
    private readonly actions: JobActionsService,
  ) {}

  @Post()
  @MinRole('DEVELOPER')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  async create(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: CreateJobDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { job, created } = await this.jobs.submit(principal, dto, idempotencyKey);
    // A replayed idempotent request returns the original job with 200 instead of 201.
    res.status(created ? 201 : 200);
    if (!created) res.setHeader('Idempotent-Replayed', 'true');
    return job;
  }

  @Get()
  list(@CurrentPrincipal() principal: Principal, @Query() query: ListJobsQuery) {
    return this.jobs.list(principal, query);
  }

  @Post('retry-failed')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  retryFailed(@CurrentPrincipal() principal: Principal, @Body() dto: RetryFailedDto) {
    return this.actions.retryMany(
      principal,
      dto.queueId ? { queueId: dto.queueId } : {},
      dto.limit,
    );
  }

  @Get(':id')
  get(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.jobs.get(principal, id);
  }

  @Post(':id/retry')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  retry(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.actions.retry(principal, id);
  }

  @Post(':id/cancel')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  cancel(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.actions.cancel(principal, id);
  }

  @Post(':id/replay')
  @MinRole('DEVELOPER')
  replay(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.actions.replay(principal, id);
  }

  @Patch(':id/priority')
  @MinRole('DEVELOPER')
  changePriority(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Body() dto: ChangePriorityDto,
  ) {
    return this.actions.changePriority(principal, id, dto.priority);
  }

  @Delete(':id')
  @MinRole('DEVELOPER')
  @HttpCode(204)
  remove(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.actions.remove(principal, id);
  }
}
