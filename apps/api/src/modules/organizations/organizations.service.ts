import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { MemberRole, Prisma } from '@jobflow/db';
import { ACCESS_REVOKED_CHANNEL, type Redis } from '@jobflow/shared';
import { AuditService } from '../../common/audit/audit.service';
import { hasRole, type UserPrincipal } from '../../common/auth/principal';
import { PrismaService } from '../../infra/prisma.service';
import { REDIS } from '../../infra/redis.module';
import { AuthService } from '../auth/auth.service';

const memberSelect = {
  id: true,
  role: true,
  createdAt: true,
  user: { select: { id: true, email: true, name: true, lastLoginAt: true } },
} as const;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async listForUser(userId: string) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: { userId },
      include: { organization: true },
      orderBy: { createdAt: 'asc' },
    });
    return memberships.map((m) => ({ ...m.organization, role: m.role }));
  }

  async create(principal: UserPrincipal, name: string) {
    const organizationId = await this.prisma.$transaction((tx) =>
      this.auth.createOrganization(tx, principal.userId, name),
    );
    await this.audit.record(
      { ...principal, organizationId, role: 'OWNER' },
      { action: 'organization.created', resourceType: 'organization', resourceId: organizationId },
    );
    return this.prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  }

  get(organizationId: string) {
    return this.prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  }

  async update(principal: UserPrincipal, name: string | undefined) {
    const org = await this.prisma.organization.update({
      where: { id: principal.organizationId },
      data: { name },
    });
    await this.audit.record(principal, {
      action: 'organization.updated',
      resourceType: 'organization',
      resourceId: org.id,
      metadata: { name: name ?? null },
    });
    return org;
  }

  listMembers(organizationId: string) {
    return this.prisma.organizationMember.findMany({
      where: { organizationId },
      select: memberSelect,
      orderBy: { createdAt: 'asc' },
    });
  }

  async addMember(principal: UserPrincipal, email: string, role: MemberRole) {
    this.assertCanGrant(principal, role);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) {
      throw new NotFoundException(
        'No user with that email. Ask them to register first, then add them.',
      );
    }

    const existing = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId: principal.organizationId, userId: user.id },
      },
    });
    if (existing) throw new ConflictException('Already a member of this organization');

    const member = await this.prisma.organizationMember.create({
      data: { organizationId: principal.organizationId, userId: user.id, role },
      select: memberSelect,
    });
    await this.audit.record(principal, {
      action: 'member.added',
      resourceType: 'member',
      resourceId: member.id,
      metadata: { userId: user.id, role },
    });
    return member;
  }

  async updateMember(principal: UserPrincipal, memberId: string, role: MemberRole) {
    const member = await this.findMember(principal.organizationId, memberId);
    this.assertCanManage(principal, member.role);
    this.assertCanGrant(principal, role);

    return this.prisma.$transaction(async (tx) => {
      if (member.role === 'OWNER' && role !== 'OWNER')
        await this.assertNotLastOwner(tx, principal.organizationId);
      const updated = await tx.organizationMember.update({
        where: { id: member.id },
        data: { role },
        select: memberSelect,
      });
      await this.audit.record(
        principal,
        {
          action: 'member.role_changed',
          resourceType: 'member',
          resourceId: member.id,
          metadata: { from: member.role, to: role },
        },
        tx,
      );
      return updated;
    });
  }

  async removeMember(principal: UserPrincipal, memberId: string): Promise<void> {
    const member = await this.findMember(principal.organizationId, memberId);
    const isSelf = member.userId === principal.userId;
    if (!isSelf) this.assertCanManage(principal, member.role);
    await this.prisma.$transaction(async (tx) => {
      if (member.role === 'OWNER') await this.assertNotLastOwner(tx, principal.organizationId);
      await tx.organizationMember.delete({ where: { id: member.id } });
      // Their sessions for this org must not outlive the membership.
      await tx.refreshToken.updateMany({
        where: { userId: member.userId, organizationId: principal.organizationId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.record(
        principal,
        {
          action: 'member.removed',
          resourceType: 'member',
          resourceId: member.id,
          metadata: { userId: member.userId },
        },
        tx,
      );
    });
    await this.redis.publish(
      ACCESS_REVOKED_CHANNEL,
      JSON.stringify({ userId: member.userId, organizationId: principal.organizationId }),
    );
  }

  private async findMember(organizationId: string, memberId: string) {
    const member = await this.prisma.organizationMember.findFirst({
      where: { id: memberId, organizationId },
    });
    if (!member) throw new NotFoundException('Member not found');
    return member;
  }

  private assertCanGrant(principal: UserPrincipal, role: MemberRole): void {
    if (role === 'OWNER' && principal.role !== 'OWNER') {
      throw new ForbiddenException('Only owners can grant the owner role');
    }
  }

  private assertCanManage(principal: UserPrincipal, targetRole: MemberRole): void {
    if (targetRole === 'OWNER' && principal.role !== 'OWNER') {
      throw new ForbiddenException('Only owners can change other owners');
    }
    if (!hasRole(principal, 'ADMIN'))
      throw new ForbiddenException('Requires the admin role or higher');
  }

  /**
   * Locks the organization row first so two owners demoting each other at the same
   * time can't both see "another owner is left".
   */
  private async assertNotLastOwner(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE`;
    const owners = await tx.organizationMember.count({
      where: { organizationId, role: 'OWNER' },
    });
    if (owners <= 1) throw new BadRequestException('An organization needs at least one owner');
  }
}
