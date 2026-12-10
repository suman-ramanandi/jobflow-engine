import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import { requireUser, type Principal } from '../../common/auth/principal';
import { UuidParam } from '../../common/http/uuid.pipe';
import {
  CreateApiKeyDto,
  CreateApplicationDto,
  RotateApiKeyDto,
  UpdateApplicationDto,
} from './applications.dto';
import { ApiKeysService } from './api-keys.service';
import { ApplicationsService } from './applications.service';

@ApiTags('applications')
@ApiBearerAuth()
@Controller('applications')
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly apiKeys: ApiKeysService,
  ) {}

  @Get()
  list(@CurrentPrincipal() principal: Principal) {
    return this.applications.list(principal);
  }

  @Post()
  @MinRole('DEVELOPER')
  create(@CurrentPrincipal() principal: Principal, @Body() dto: CreateApplicationDto) {
    return this.applications.create(principal, dto);
  }

  @Get(':id')
  get(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.applications.get(principal, id);
  }

  @Patch(':id')
  @MinRole('DEVELOPER')
  update(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Body() dto: UpdateApplicationDto,
  ) {
    return this.applications.update(principal, id, dto);
  }

  @Delete(':id')
  @MinRole('ADMIN')
  @HttpCode(204)
  remove(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.applications.remove(principal, id);
  }

  @Get(':id/api-keys')
  listKeys(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.apiKeys.list(requireUser(principal), id);
  }

  @Post(':id/api-keys')
  @MinRole('DEVELOPER')
  createKey(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.apiKeys.create(requireUser(principal), id, dto.name, dto.expiresAt);
  }

  @Post(':id/api-keys/:keyId/rotate')
  @MinRole('DEVELOPER')
  rotateKey(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Param('keyId', UuidParam) keyId: string,
    @Body() dto: RotateApiKeyDto,
  ) {
    return this.apiKeys.rotate(requireUser(principal), id, keyId, dto.gracePeriodSeconds);
  }

  @Delete(':id/api-keys/:keyId')
  @MinRole('DEVELOPER')
  @HttpCode(204)
  revokeKey(
    @CurrentPrincipal() principal: Principal,
    @Param('id', UuidParam) id: string,
    @Param('keyId', UuidParam) keyId: string,
  ) {
    return this.apiKeys.revoke(requireUser(principal), id, keyId);
  }
}
