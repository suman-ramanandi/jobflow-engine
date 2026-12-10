import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { MemberRole } from '@jobflow/db';
import type { Request } from 'express';
import { PrismaService } from '../../infra/prisma.service';
import { looksLikeApiKey, parseApiKey, secretMatches } from './api-key-crypto';
import { ALLOW_API_KEY, IS_PUBLIC, MIN_ROLE } from './decorators';
import { hasRole, type ApiKeyPrincipal, type Principal } from './principal';
import { TokenService } from './token.service';

const LAST_USED_RESOLUTION_MS = 60_000;

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const token = bearerToken(req);
    if (!token) throw new UnauthorizedException('Missing bearer token');

    let principal: Principal;
    if (looksLikeApiKey(token)) {
      if (!this.reflector.getAllAndOverride<boolean>(ALLOW_API_KEY, targets)) {
        throw new ForbiddenException('This endpoint does not accept API keys');
      }
      principal = await this.authenticateApiKey(token);
    } else {
      try {
        principal = this.tokens.verifyAccessToken(token);
      } catch {
        throw new UnauthorizedException('Invalid or expired access token');
      }
    }

    const minRole = this.reflector.getAllAndOverride<MemberRole>(MIN_ROLE, targets);
    if (minRole && !hasRole(principal, minRole)) {
      throw new ForbiddenException(`Requires the ${minRole.toLowerCase()} role or higher`);
    }

    req.principal = principal;
    return true;
  }

  private async authenticateApiKey(raw: string): Promise<ApiKeyPrincipal> {
    const parsed = parseApiKey(raw);
    if (!parsed) throw new UnauthorizedException('Malformed API key');

    const key = await this.prisma.apiKey.findUnique({ where: { prefix: parsed.prefix } });
    const now = new Date();
    if (
      !key ||
      key.revokedAt ||
      (key.expiresAt && key.expiresAt <= now) ||
      !secretMatches(parsed.secret, key.keyHash)
    ) {
      throw new UnauthorizedException('Invalid API key');
    }

    // Avoid a write per request; minute resolution is enough for "last used".
    if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS) {
      await this.prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: now } });
    }

    return {
      kind: 'apiKey',
      apiKeyId: key.id,
      organizationId: key.organizationId,
      applicationId: key.applicationId,
      role: 'DEVELOPER',
    };
  }
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && value ? value : null;
}
