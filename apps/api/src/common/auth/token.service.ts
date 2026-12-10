import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { MemberRole } from '@jobflow/db';
import { createHmac, randomBytes } from 'node:crypto';
import { ENV, type Env } from '../../config/env';
import type { UserPrincipal } from './principal';

interface AccessClaims {
  sub: string;
  org: string;
  role: MemberRole;
  typ: 'access';
}

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  signAccessToken(principal: Omit<UserPrincipal, 'kind'>): string {
    const claims: AccessClaims = {
      sub: principal.userId,
      org: principal.organizationId,
      role: principal.role,
      typ: 'access',
    };
    return this.jwt.sign(claims, {
      secret: this.env.JWT_ACCESS_SECRET,
      expiresIn: this.env.JWT_ACCESS_TTL as `${number}m`,
      algorithm: 'HS256',
    });
  }

  verifyAccessToken(token: string): UserPrincipal {
    const claims = this.jwt.verify<AccessClaims>(token, {
      secret: this.env.JWT_ACCESS_SECRET,
      algorithms: ['HS256'],
    });
    if (claims.typ !== 'access') throw new Error('Not an access token');
    return { kind: 'user', userId: claims.sub, organizationId: claims.org, role: claims.role };
  }

  /** Refresh tokens are opaque; the database stores a keyed hash so a DB leak can't mint sessions. */
  newRefreshToken(): string {
    return randomBytes(48).toString('base64url');
  }

  hashRefreshToken(token: string): string {
    return createHmac('sha256', this.env.JWT_REFRESH_SECRET).update(token).digest('hex');
  }

  get accessTokenTtlSeconds(): number {
    const ttl = this.env.JWT_ACCESS_TTL;
    const value = Number(ttl.slice(0, -1));
    const unit = { s: 1, m: 60, h: 3600, d: 86400 }[ttl.slice(-1) as 's' | 'm' | 'h' | 'd'];
    return value * unit;
  }
}
