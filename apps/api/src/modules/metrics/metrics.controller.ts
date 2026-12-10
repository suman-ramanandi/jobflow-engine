import {
  Controller,
  Get,
  Headers,
  Inject,
  Query,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Redis } from '@jobflow/shared';
import type { Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { CurrentPrincipal, Public } from '../../common/auth/decorators';
import type { Principal } from '../../common/auth/principal';
import { RawResponse } from '../../common/http/envelope.interceptor';
import { PrismaService } from '../../infra/prisma.service';
import { REDIS } from '../../infra/redis.module';
import { MetricsService, RANGES, type Range } from './metrics.service';
import { PrometheusService } from './prometheus.service';

@ApiTags('metrics')
@Controller()
export class MetricsController {
  constructor(
    private readonly metrics: MetricsService,
    private readonly prometheus: PrometheusService,
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get('metrics')
  @ApiBearerAuth()
  @ApiQuery({ name: 'range', enum: Object.keys(RANGES), required: false })
  dashboard(@CurrentPrincipal() principal: Principal, @Query('range') range?: string) {
    const selected: Range = range && range in RANGES ? (range as Range) : '1h';
    return this.metrics.dashboard(principal.organizationId, selected);
  }

  /** Prometheus scrape target. Protect it with METRICS_TOKEN or keep it off the public proxy. */
  @Public()
  @RawResponse()
  @Get('metrics/prometheus')
  async scrape(
    @Headers('authorization') auth: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const expected = process.env.METRICS_TOKEN;
    if (expected) {
      const given = Buffer.from(auth?.replace(/^Bearer /i, '') ?? '');
      const want = Buffer.from(expected);
      if (given.length !== want.length || !timingSafeEqual(given, want))
        throw new UnauthorizedException();
    }
    res.setHeader('Content-Type', this.prometheus.registry.contentType);
    res.send(await this.prometheus.registry.metrics());
  }

  @Public()
  @Get('health')
  health() {
    return { status: 'ok', uptimeSeconds: Math.round(process.uptime()) };
  }

  @Public()
  @Get('ready')
  async ready() {
    const checks = await Promise.allSettled([this.prisma.$queryRaw`SELECT 1`, this.redis.ping()]);
    const [postgres, redis] = checks.map((c) => (c.status === 'fulfilled' ? 'up' : 'down'));
    const body = {
      status: postgres === 'up' && redis === 'up' ? 'ready' : 'not_ready',
      checks: { postgres, redis },
    };
    if (body.status !== 'ready') throw new ServiceUnavailableException(body);
    return body;
  }
}
