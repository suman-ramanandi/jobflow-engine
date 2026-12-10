import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Invitation, MemberRole } from '@jobflow/db';
import { createHash, randomBytes } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import type { UserPrincipal } from '../../common/auth/principal';
import { ENV, type Env } from '../../config/env';
import { MailerService } from '../../infra/mailer.service';
import { PrismaService } from '../../infra/prisma.service';

const publicFields = {
  id: true,
  email: true,
  role: true,
  expiresAt: true,
  acceptedAt: true,
  revokedAt: true,
  createdAt: true,
  invitedBy: { select: { id: true, name: true, email: true } },
} as const;

/** The token is 256 random bits, so a plain SHA-256 is enough to make a leaked table useless. */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class InvitationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: MailerService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  list(organizationId: string) {
    return this.prisma.invitation.findMany({
      where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: publicFields,
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(principal: UserPrincipal, email: string, role: MemberRole) {
    if (role === 'OWNER' && principal.role !== 'OWNER') {
      throw new ForbiddenException('Only owners can invite owners');
    }
    const alreadyMember = await this.prisma.organizationMember.findFirst({
      where: { organizationId: principal.organizationId, user: { email } },
    });
    if (alreadyMember) throw new ConflictException('Already a member of this organization');

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + this.env.INVITATION_TTL_HOURS * 3_600_000);

    const { invitation, organization } = await this.prisma.$transaction(async (tx) => {
      // One live invitation per address: a new one replaces any that is still pending.
      await tx.invitation.updateMany({
        where: {
          organizationId: principal.organizationId,
          email,
          acceptedAt: null,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      const invitation = await tx.invitation.create({
        data: {
          organizationId: principal.organizationId,
          email,
          role,
          tokenHash: hashToken(token),
          invitedById: principal.userId,
          expiresAt,
        },
        select: publicFields,
      });
      await this.audit.record(
        principal,
        {
          action: 'invitation.created',
          resourceType: 'invitation',
          resourceId: invitation.id,
          metadata: { email, role },
        },
        tx,
      );
      const organization = await tx.organization.findUniqueOrThrow({
        where: { id: principal.organizationId },
        select: { name: true },
      });
      return { invitation, organization };
    });

    const link = `${this.publicUrl}/invite/${token}`;
    const emailSent = await this.mailer.send(
      invitationMail(email, organization.name, invitation.invitedBy.name, role, link, expiresAt),
    );
    // The admin always gets the link too, so an invitation still works without SMTP.
    return { ...invitation, link, emailSent };
  }

  async revoke(principal: UserPrincipal, id: string): Promise<void> {
    const { count } = await this.prisma.invitation.updateMany({
      where: { id, organizationId: principal.organizationId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Invitation not found or no longer pending');
    await this.audit.record(principal, {
      action: 'invitation.revoked',
      resourceType: 'invitation',
      resourceId: id,
    });
  }

  /** What the invite page shows before the person signs in. */
  async preview(token: string) {
    const invitation = await this.findUsable(token);
    const organization = await this.prisma.organization.findUniqueOrThrow({
      where: { id: invitation.organizationId },
      select: { name: true },
    });
    return {
      organizationName: organization.name,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
    };
  }

  async accept(principal: UserPrincipal, token: string) {
    const invitation = await this.findUsable(token);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    // A forwarded link must not let someone else in.
    if (user.email !== invitation.email) {
      throw new ForbiddenException('This invitation was sent to a different email address');
    }

    return this.prisma.$transaction(async (tx) => {
      // Single use even under concurrent accepts: only one update can match.
      const { count } = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date(), acceptedById: user.id },
      });
      if (count === 0) throw new GoneException('This invitation has already been used');

      const existing = await tx.organizationMember.findUnique({
        where: {
          organizationId_userId: { organizationId: invitation.organizationId, userId: user.id },
        },
      });
      if (existing) throw new ConflictException('Already a member of this organization');

      const member = await tx.organizationMember.create({
        data: { organizationId: invitation.organizationId, userId: user.id, role: invitation.role },
      });
      await this.audit.record(
        { ...principal, organizationId: invitation.organizationId, role: invitation.role },
        {
          action: 'invitation.accepted',
          resourceType: 'invitation',
          resourceId: invitation.id,
          metadata: { memberId: member.id, role: invitation.role },
        },
        tx,
      );
      return { organizationId: invitation.organizationId, role: member.role };
    });
  }

  /** Unknown, revoked, used and expired tokens all look the same from outside. */
  private async findUsable(token: string): Promise<Invitation> {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (
      !invitation ||
      invitation.acceptedAt ||
      invitation.revokedAt ||
      invitation.expiresAt <= new Date()
    ) {
      throw new NotFoundException('This invitation is invalid or has expired');
    }
    return invitation;
  }

  private get publicUrl(): string {
    return (this.env.PUBLIC_URL ?? this.env.CORS_ORIGINS[0] ?? '').replace(/\/$/, '');
  }
}

function invitationMail(
  to: string,
  organization: string,
  inviter: string,
  role: MemberRole,
  link: string,
  expiresAt: Date,
) {
  const roleName = role.toLowerCase();
  const until = expiresAt.toUTCString();
  return {
    to,
    subject: `${inviter} invited you to ${organization} on JobFlow`,
    text: `${inviter} invited you to join ${organization} on JobFlow as ${roleName}.\n\nAccept: ${link}\n\nThe link works once and expires ${until}. If you weren't expecting it, ignore this email.`,
    html: `<p>${escape(inviter)} invited you to join <strong>${escape(organization)}</strong> on JobFlow as ${roleName}.</p><p><a href="${escape(link)}">Accept the invitation</a></p><p>The link works once and expires ${until}. If you weren't expecting it, ignore this email.</p>`,
  };
}

function escape(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
