import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AllowApiKey, CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { UuidParam } from '../../common/http/uuid.pipe';
import { CreateQueueDto, ListQueuesQuery, UpdateQueueDto } from './queues.dto';
import { QueuesService } from './queues.service';

@ApiTags('queues')
@ApiBearerAuth()
@Controller('queues')
export class QueuesController {
  constructor(private readonly queues: QueuesService) {}

  @Get()
  @AllowApiKey()
  list(@CurrentPrincipal() principal: Principal, @Query() query: ListQueuesQuery) {
    return this.queues.list(principal, query);
  }

  @Post()
  @AllowApiKey()
  @MinRole('DEVELOPER')
  create(@CurrentPrincipal() principal: Principal, @Body() dto: CreateQueueDto) {
    return this.queues.create(principal, dto);
  }

  @Get(':id')
  @AllowApiKey()
  get(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.queues.get(principal, id);
  }

  @Patch(':id')
  @AllowApiKey()
  @MinRole('DEVELOPER')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateQueueDto,
  ) {
    return this.queues.update(principal, id, dto);
  }

  @Delete(':id')
  @MinRole('ADMIN')
  @HttpCode(204)
  remove(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.queues.remove(principal, id);
  }

  @Post(':id/pause')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  pause(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.queues.pause(principal, id);
  }

  @Post(':id/resume')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  resume(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.queues.resume(principal, id);
  }
}
