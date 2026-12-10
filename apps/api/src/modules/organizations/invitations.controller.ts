import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentPrincipal, Public } from '../../common/auth/decorators';
import { requireUser, type Principal } from '../../common/auth/principal';
import { CrossTenant } from '../../common/auth/tenant-context.interceptor';
import { InvitationTokenPipe } from './invitation-token.pipe';
import { InvitationsService } from './invitations.service';

/** The invitee's side. Creating and revoking live under /organizations/current/invitations. */
@ApiTags('organizations')
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invites: InvitationsService) {}

  @Get(':token')
  @Public()
  preview(@Param('token', InvitationTokenPipe) token: string) {
    return this.invites.preview(token);
  }

  @Post(':token/accept')
  @ApiBearerAuth()
  // The invitation belongs to the organization being joined, not the caller's current one.
  @CrossTenant()
  @HttpCode(200)
  accept(
    @CurrentPrincipal() principal: Principal,
    @Param('token', InvitationTokenPipe) token: string,
  ) {
    return this.invites.accept(requireUser(principal), token);
  }
}
