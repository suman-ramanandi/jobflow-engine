import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MailerService } from '../../infra/mailer.service';
import { AuditLogService } from './audit-log.service';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

@Module({
  imports: [AuthModule],
  controllers: [OrganizationsController, InvitationsController],
  providers: [OrganizationsService, AuditLogService, InvitationsService, MailerService],
})
export class OrganizationsModule {}
