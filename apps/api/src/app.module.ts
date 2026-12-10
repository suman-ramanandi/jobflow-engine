import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import { AuthGuard } from './common/auth/auth.guard';
import { TenantContextInterceptor } from './common/auth/tenant-context.interceptor';
import { CommonModule } from './common/common.module';
import { EnvelopeInterceptor } from './common/http/envelope.interceptor';
import { HttpExceptionFilter } from './common/http/http-exception.filter';
import { CredentialThrottlerGuard } from './common/http/throttler.guard';
import { ENV, loadEnv, type Env } from './config/env';
import { ConfigModule } from './infra/config.module';
import { InfraModule } from './infra/redis.module';
import { ApplicationsModule } from './modules/applications/applications.module';
import { AuthModule } from './modules/auth/auth.module';
import { DeadLetterModule } from './modules/dead-letter/dead-letter.module';
import { EventsModule } from './modules/events/events.module';
import { JobsModule } from './modules/jobs/jobs.module';
import { HttpMetricsInterceptor } from './modules/metrics/http-metrics.interceptor';
import { MetricsModule } from './modules/metrics/metrics.module';
import { OrganizationsModule } from './modules/organizations/organizations.module';
import { QueuesModule } from './modules/queues/queues.module';
import { SchedulesModule } from './modules/schedules/schedules.module';
import { WorkersModule } from './modules/workers/workers.module';

const env = loadEnv();

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        genReqId: (req) => req.id as string,
        customProps: (req) => ({ requestId: req.id }),
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'res.headers["set-cookie"]',
            '*.password',
            '*.passwordHash',
            '*.accessToken',
            '*.refreshToken',
            '*.token',
            '*.key',
            '*.keyHash',
            '*.secret',
          ],
          censor: '[redacted]',
        },
        autoLogging: {
          ignore: (req) => req.url === '/api/v1/health' || req.url === '/api/v1/metrics/prometheus',
        },
        transport:
          env.NODE_ENV === 'development'
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
      },
    }),
    ThrottlerModule.forRootAsync({
      inject: [ENV],
      useFactory: (config: Env) => [{ ttl: 60_000, limit: config.RATE_LIMIT_PER_MINUTE }],
    }),
    InfraModule,
    CommonModule,
    AuthModule,
    OrganizationsModule,
    ApplicationsModule,
    QueuesModule,
    JobsModule,
    DeadLetterModule,
    WorkersModule,
    SchedulesModule,
    EventsModule,
    MetricsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: CredentialThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: HttpExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: HttpMetricsInterceptor },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
})
export class AppModule {}
