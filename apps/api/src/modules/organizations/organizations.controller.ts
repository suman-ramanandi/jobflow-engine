import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal, MinRole } from '../../common/auth/decorators';
import { requireUser, type Principal } from '../../common/auth/principal';
import { CrossTenant } from '../../common/auth/tenant-context.interceptor';
import { CursorQuery } from '../../common/http/pagination.dto';
import { UuidParam } from '../../common/http/uuid.pipe';
import {
  AddMemberDto,
  CreateOrganizationDto,
  UpdateMemberDto,
  UpdateOrganizationDto,
} from './organizations.dto';
import { AuditLogService } from './audit-log.service';
import { InvitationsService } from './invitations.service';
import { OrganizationsService } from './organizations.service';

@ApiTags('organizations')
@ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly organizations: OrganizationsService,
    private readonly auditLog: AuditLogService,
    private readonly invites: InvitationsService,
  ) {}

  @Get()
  list(@CurrentPrincipal() principal: Principal) {
    return this.organizations.listForUser(requireUser(principal).userId);
  }

  @Post()
  @CrossTenant()
  create(@CurrentPrincipal() principal: Principal, @Body() dto: CreateOrganizationDto) {
    return this.organizations.create(requireUser(principal), dto.name);
  }

  @Get('current')
  current(@CurrentPrincipal() principal: Principal) {
    return this.organizations.get(principal.organizationId);
  }

  @Patch('current')
  @MinRole('ADMIN')
  update(@CurrentPrincipal() principal: Principal, @Body() dto: UpdateOrganizationDto) {
    return this.organizations.update(requireUser(principal), dto.name);
  }

  @Get('current/members')
  members(@CurrentPrincipal() principal: Principal) {
    return this.organizations.listMembers(principal.organizationId);
  }

  @Post('current/members')
  @MinRole('ADMIN')
  addMember(@CurrentPrincipal() principal: Principal, @Body() dto: AddMemberDto) {
    return this.organizations.addMember(requireUser(principal), dto.email, dto.role);
  }

  @Patch('current/members/:memberId')
  @MinRole('ADMIN')
  updateMember(
    @CurrentPrincipal() principal: Principal,
    @Param('memberId', UuidParam) memberId: string,
    @Body() dto: UpdateMemberDto,
  ) {
    return this.organizations.updateMember(requireUser(principal), memberId, dto.role);
  }

  @Delete('current/members/:memberId')
  @HttpCode(204)
  removeMember(
    @CurrentPrincipal() principal: Principal,
    @Param('memberId', UuidParam) memberId: string,
  ) {
    return this.organizations.removeMember(requireUser(principal), memberId);
  }

  @Get('current/invitations')
  @MinRole('ADMIN')
  invitations(@CurrentPrincipal() principal: Principal) {
    return this.invites.list(principal.organizationId);
  }

  @Post('current/invitations')
  @MinRole('ADMIN')
  invite(@CurrentPrincipal() principal: Principal, @Body() dto: AddMemberDto) {
    return this.invites.create(requireUser(principal), dto.email, dto.role);
  }

  @Delete('current/invitations/:id')
  @MinRole('ADMIN')
  @HttpCode(204)
  revokeInvitation(@CurrentPrincipal() principal: Principal, @Param('id', UuidParam) id: string) {
    return this.invites.revoke(requireUser(principal), id);
  }

  @Get('current/audit-logs')
  @MinRole('ADMIN')
  auditLogs(@CurrentPrincipal() principal: Principal, @Query() query: CursorQuery) {
    return this.auditLog.list(principal.organizationId, query);
  }
}
