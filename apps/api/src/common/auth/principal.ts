import { ForbiddenException } from '@nestjs/common';
import type { MemberRole } from '@jobflow/db';

export interface UserPrincipal {
  kind: 'user';
  userId: string;
  organizationId: string;
  role: MemberRole;
}

/** API keys belong to one application and can only touch that application's resources. */
export interface ApiKeyPrincipal {
  kind: 'apiKey';
  apiKeyId: string;
  organizationId: string;
  applicationId: string;
  role: 'DEVELOPER';
}

export type Principal = UserPrincipal | ApiKeyPrincipal;

const roleRank: Record<MemberRole, number> = { VIEWER: 0, DEVELOPER: 1, ADMIN: 2, OWNER: 3 };

export function hasRole(principal: Principal, minimum: MemberRole): boolean {
  return roleRank[principal.role] >= roleRank[minimum];
}

export function outranks(a: MemberRole, b: MemberRole): boolean {
  return roleRank[a] > roleRank[b];
}

/**
 * The base `where` for any tenant-owned query. Every repository call goes through
 * this so a missing organization filter is a type error rather than a data leak.
 */
export function tenantScope(principal: Principal): {
  organizationId: string;
  applicationId?: string;
} {
  return principal.kind === 'apiKey'
    ? { organizationId: principal.organizationId, applicationId: principal.applicationId }
    : { organizationId: principal.organizationId };
}

export function actorOf(principal: Principal): { actorType: 'USER' | 'API_KEY'; actorId: string } {
  return principal.kind === 'user'
    ? { actorType: 'USER', actorId: principal.userId }
    : { actorType: 'API_KEY', actorId: principal.apiKeyId };
}

export function requireUser(principal: Principal): UserPrincipal {
  if (principal.kind !== 'user')
    throw new ForbiddenException('Requires a signed-in user, not an API key');
  return principal;
}
