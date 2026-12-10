import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AllowApiKey, CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { UuidParam } from '../../common/http/uuid.pipe';
import { CreateScheduleDto, UpdateScheduleDto } from './schedules.dto';
import { SchedulesService } from './schedules.service';

@ApiTags('schedules')
@ApiBearerAuth()
@AllowApiKey()
@Controller('schedules')
export class SchedulesController {
  constructor(private readonly schedules: SchedulesService) {}

  @Get()
  @ApiQuery({ name: 'queueId', required: false })
  list(
    @CurrentPrincipal() principal: Principal,
    @Query('queueId', new ParseUUIDPipe({ optional: true })) queueId?: string,
  ) {
    return this.schedules.list(principal, queueId);
  }

  @Post()
  @MinRole('DEVELOPER')
  create(@CurrentPrincipal() principal: Principal, @Body() dto: CreateScheduleDto) {
    return this.schedules.create(principal, dto);
  }

  @Get(':id')
  get(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.schedules.get(principal, id);
  }

  @Get(':id/runs')
  runs(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.schedules.runs(principal, id);
  }

  @Patch(':id')
  @MinRole('DEVELOPER')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateScheduleDto,
  ) {
    return this.schedules.update(principal, id, dto);
  }

  @Post(':id/pause')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  pause(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.schedules.pause(principal, id);
  }

  @Post(':id/resume')
  @MinRole('DEVELOPER')
  @HttpCode(200)
  resume(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.schedules.resume(principal, id);
  }

  @Delete(':id')
  @MinRole('DEVELOPER')
  @HttpCode(204)
  remove(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.schedules.remove(principal, id);
  }
}
