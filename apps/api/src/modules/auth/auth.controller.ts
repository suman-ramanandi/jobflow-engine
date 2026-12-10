import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CurrentPrincipal, Public } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { ENV, type Env } from '../../config/env';
import { LoginDto, RegisterDto, SwitchOrganizationDto } from './auth.dto';
import { AuthService, type ClientInfo, type Session } from './auth.service';

const REFRESH_COOKIE = 'jf_refresh';
const COOKIE_PATH = '/api/v1/auth';
const strictAuthLimit = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Throttle(strictAuthLimit)
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.register(dto, clientInfo(req)));
  }

  @Public()
  @Throttle(strictAuthLimit)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.respond(res, await this.auth.login(dto, clientInfo(req)));
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertSameOrigin(req);
    const token = refreshTokenFrom(req);
    if (!token) throw new UnauthorizedException('Missing refresh token');
    try {
      return this.respond(res, await this.auth.refresh(token, clientInfo(req)));
    } catch (err) {
      this.clearCookie(res);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    this.assertSameOrigin(req);
    await this.auth.logout(refreshTokenFrom(req));
    this.clearCookie(res);
  }

  @ApiBearerAuth()
  @Get('me')
  me(@CurrentPrincipal() principal: Principal) {
    if (principal.kind !== 'user') throw new ForbiddenException();
    return this.auth.me(principal);
  }

  @ApiBearerAuth()
  @Post('switch-organization')
  @HttpCode(200)
  async switchOrganization(
    @CurrentPrincipal() principal: Principal,
    @Body() dto: SwitchOrganizationDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (principal.kind !== 'user') throw new ForbiddenException();
    const session = await this.auth.switchOrganization(
      principal,
      dto.organizationId,
      refreshTokenFrom(req),
      clientInfo(req),
    );
    return this.respond(res, session);
  }

  /**
   * The refresh token goes out only as an httpOnly cookie, never in the body, so page
   * scripts can't read it. Non-browser clients should use API keys instead.
   */
  private respond(res: Response, session: Session) {
    res.cookie(REFRESH_COOKIE, session.refreshToken, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: session.refreshExpiresAt,
    });
    return {
      accessToken: session.accessToken,
      tokenType: 'Bearer',
      expiresIn: session.expiresIn,
      organizationId: session.organizationId,
      role: session.role,
    };
  }

  private clearCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, { path: COOKIE_PATH });
  }

  /**
   * SameSite=strict already keeps cross-site requests from carrying the cookie; the
   * Origin check covers older browsers and same-site subdomains we don't trust.
   */
  private assertSameOrigin(req: Request): void {
    const origin = req.headers.origin;
    if (origin && !this.env.CORS_ORIGINS.includes(origin)) {
      throw new ForbiddenException('Origin not allowed');
    }
  }
}

function refreshTokenFrom(req: Request): string | undefined {
  const cookies = req.cookies as Record<string, string> | undefined;
  return cookies?.[REFRESH_COOKIE];
}

function clientInfo(req: Request): ClientInfo {
  return { userAgent: req.headers['user-agent'], ipAddress: req.ip };
}
