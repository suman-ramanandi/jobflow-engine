import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { MemberRole, RefreshToken, TransactionClient } from '@jobflow/db';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../../common/audit/audit.service';
import type { UserPrincipal } from '../../common/auth/principal';
import { TokenService } from '../../common/auth/token.service';
import { slugify, withSuffix } from '../../common/slug';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import type { LoginDto, RegisterDto } from './auth.dto';
import { hashPassword, verifyPassword } from './password';

/** How long a just-rotated refresh token still works for a concurrent request. */
const REFRESH_REUSE_GRACE_MS = 10_000;

export interface ClientInfo {
  userAgent?: string;
  ipAddress?: string;
}

export interface Session {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  organizationId: string;
  role: MemberRole;
}

// Verifying against a throwaway hash keeps login timing the same whether or not the email exists.
const DUMMY_HASH = hashPassword('jobflow-timing-equaliser');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async register(dto: RegisterDto, client: ClientInfo): Promise<Session> {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) throw new ConflictException('An account with this email already exists');

    const passwordHash = await hashPassword(dto.password);
    const { user, organizationId } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: dto.email, name: dto.name, passwordHash },
      });
      const organizationId = await this.createOrganization(
        tx,
        user.id,
        dto.organizationName ?? `${dto.name}'s workspace`,
      );
      return { user, organizationId };
    });

    await this.audit.record(
      { kind: 'user', userId: user.id, organizationId, role: 'OWNER' },
      { action: 'user.registered', resourceType: 'user', resourceId: user.id },
    );
    return this.startSession(user.id, organizationId, 'OWNER', randomUUID(), client);
  }

  async login(dto: LoginDto, client: ClientInfo): Promise<Session> {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    const valid = await verifyPassword(dto.password, user?.passwordHash ?? (await DUMMY_HASH));
    if (!user || !valid) throw new UnauthorizedException('Invalid email or password');

    let membership = user.memberships[0];
    if (!membership) {
      // Removed from every organization: give them a fresh personal one rather than a dead end.
      const organizationId = await this.prisma.$transaction((tx) =>
        this.createOrganization(tx, user.id, `${user.name}'s workspace`),
      );
      membership = await this.prisma.organizationMember.findUniqueOrThrow({
        where: { organizationId_userId: { organizationId, userId: user.id } },
      });
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const principal: UserPrincipal = {
      kind: 'user',
      userId: user.id,
      organizationId: membership.organizationId,
      role: membership.role,
    };
    await this.audit.record(principal, {
      action: 'user.login',
      resourceType: 'user',
      resourceId: user.id,
    });
    return this.startSession(
      user.id,
      membership.organizationId,
      membership.role,
      randomUUID(),
      client,
    );
  }

  /**
   * Rotate a refresh token. Presenting a token that was already rotated means it
   * leaked (or the client is buggy); either way the whole token family is revoked.
   */
  async refresh(token: string, client: ClientInfo): Promise<Session> {
    const hash = this.tokens.hashRefreshToken(token);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hash } });
    if (!stored) throw new UnauthorizedException('Invalid refresh token');

    if (stored.revokedAt && !(await this.inReuseGrace(stored, client))) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    if (stored.expiresAt <= new Date()) throw new UnauthorizedException('Refresh token expired');

    const membership = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId: stored.organizationId, userId: stored.userId },
      },
    });
    if (!membership) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException('No longer a member of this organization');
    }

    const session = this.buildSession(membership.organizationId, membership.role, stored.userId);

    // A second tab presenting the token we just rotated: give it its own successor in
    // the same family rather than treating it as theft.
    if (stored.revokedAt) {
      await this.persistRefreshToken(this.prisma, session, stored.userId, stored.familyId, client);
      return session;
    }

    // The conditional update makes rotation race-safe: of two concurrent refreshes
    // with the same token, only one sees revokedAt still null.
    const rotated = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) return null;
      const next = await this.persistRefreshToken(
        tx,
        session,
        stored.userId,
        stored.familyId,
        client,
      );
      await tx.refreshToken.update({ where: { id: stored.id }, data: { replacedById: next } });
      return session;
    });
    if (rotated) return rotated;

    // Lost the race to a concurrent refresh with the same token: same grace rules.
    const current = await this.prisma.refreshToken.findUniqueOrThrow({ where: { id: stored.id } });
    if (!(await this.inReuseGrace(current, client))) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException('Refresh token reuse detected; please sign in again');
    }
    await this.persistRefreshToken(this.prisma, session, stored.userId, stored.familyId, client);
    return session;
  }

  /**
   * Two tabs share one cookie, so both can refresh with the same token at the same
   * moment. A token rotated in the last few seconds, by the same browser, whose
   * successor is still live, is a race rather than a replay.
   */
  private async inReuseGrace(token: RefreshToken, client: ClientInfo): Promise<boolean> {
    if (!token.revokedAt || !token.replacedById) return false;
    if (Date.now() - token.revokedAt.getTime() > REFRESH_REUSE_GRACE_MS) return false;
    if ((token.userAgent ?? undefined) !== client.userAgent?.slice(0, 512)) return false;
    const successor = await this.prisma.refreshToken.findUnique({
      where: { id: token.replacedById },
    });
    return !!successor && !successor.revokedAt;
  }

  async logout(token: string | undefined): Promise<void> {
    if (!token) return;
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: this.tokens.hashRefreshToken(token) },
    });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  async switchOrganization(
    principal: UserPrincipal,
    organizationId: string,
    currentRefreshToken: string | undefined,
    client: ClientInfo,
  ): Promise<Session> {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId: principal.userId } },
    });
    if (!membership) throw new ForbiddenException('Not a member of that organization');

    await this.logout(currentRefreshToken);
    return this.startSession(
      principal.userId,
      organizationId,
      membership.role,
      randomUUID(),
      client,
    );
  }

  async me(principal: UserPrincipal) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: principal.userId },
      select: {
        id: true,
        email: true,
        name: true,
        createdAt: true,
        lastLoginAt: true,
        memberships: {
          select: { role: true, organization: { select: { id: true, name: true, slug: true } } },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    const { memberships, ...profile } = user;
    return {
      user: profile,
      organizationId: principal.organizationId,
      role: principal.role,
      organizations: memberships.map((m) => ({ ...m.organization, role: m.role })),
    };
  }

  async createOrganization(tx: TransactionClient, ownerId: string, name: string): Promise<string> {
    const base = slugify(name);
    const taken = await tx.organization.findUnique({ where: { slug: base } });
    const org = await tx.organization.create({
      data: { name, slug: taken ? withSuffix(base) : base },
    });
    await tx.organizationMember.create({
      data: { organizationId: org.id, userId: ownerId, role: 'OWNER' },
    });
    return org.id;
  }

  private async startSession(
    userId: string,
    organizationId: string,
    role: MemberRole,
    familyId: string,
    client: ClientInfo,
  ): Promise<Session> {
    const session = this.buildSession(organizationId, role, userId);
    await this.persistRefreshToken(this.prisma, session, userId, familyId, client);
    return session;
  }

  private buildSession(organizationId: string, role: MemberRole, userId: string): Session {
    const token = this.tokens.newRefreshToken();
    return {
      accessToken: this.tokens.signAccessToken({ userId, organizationId, role }),
      expiresIn: this.tokens.accessTokenTtlSeconds,
      refreshToken: token,
      refreshExpiresAt: new Date(Date.now() + this.env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      organizationId,
      role,
    };
  }

  private async persistRefreshToken(
    tx: TransactionClient,
    session: Session,
    userId: string,
    familyId: string,
    client: ClientInfo,
  ): Promise<string> {
    const record = await tx.refreshToken.create({
      data: {
        userId,
        organizationId: session.organizationId,
        familyId,
        tokenHash: this.tokens.hashRefreshToken(session.refreshToken),
        expiresAt: session.refreshExpiresAt,
        userAgent: client.userAgent?.slice(0, 512),
        ipAddress: client.ipAddress,
      },
    });
    return record.id;
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
