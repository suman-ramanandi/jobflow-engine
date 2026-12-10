import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { randomUUID } from 'node:crypto';
import type { ServerOptions } from 'socket.io';
import { AppModule } from './app.module';
import { requestContext } from './common/http/request-context';
import { ENV, type Env } from './config/env';

const REQUEST_ID_PATTERN = /^[\w.-]{1,128}$/;

class CorsIoAdapter extends IoAdapter {
  constructor(
    app: INestApplication,
    private readonly origins: string[],
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions) {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.origins, credentials: true },
    });
  }
}

/** Builds the configured app without listening, so tests can drive it with supertest. */
export async function createApp(
  options: { logger?: boolean } = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
    ...(options.logger === false && { logger: false }),
  });
  const env = app.get<Env>(ENV);
  if (options.logger !== false) app.useLogger(app.get(Logger));

  if (env.TRUST_PROXY) app.set('trust proxy', env.TRUST_PROXY);
  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    const incoming = req.headers['x-request-id'];
    const id =
      typeof incoming === 'string' && REQUEST_ID_PATTERN.test(incoming) ? incoming : randomUUID();
    req.id = id;
    res.setHeader('X-Request-Id', id);
    requestContext.run(
      { requestId: id, ipAddress: req.ip, userAgent: req.headers['user-agent'] },
      next,
    );
  });

  // upgrade-insecure-requests would send the docs page's own assets to https on a
  // plain-http install (localhost, or before TLS is set up), leaving it blank.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { upgradeInsecureRequests: env.COOKIE_SECURE ? [] : null },
      },
    }),
  );
  app.use(cookieParser());
  // Leaves room for the JSON envelope around a max-size payload.
  const bodyLimit = Number(process.env.JOBFLOW_MAX_PAYLOAD_BYTES ?? 262_144) + 64 * 1024;
  app.useBodyParser('json', { limit: bodyLimit });

  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed'],
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useWebSocketAdapter(new CorsIoAdapter(app, env.CORS_ORIGINS));
  app.enableShutdownHooks();

  const docs = new DocumentBuilder()
    .setTitle('JobFlow Engine API')
    .setDescription('Background job processing: applications, queues, jobs, schedules and workers.')
    .setVersion('1.0')
    .addBearerAuth({
      type: 'http',
      scheme: 'bearer',
      description: 'Access token (JWT) or application API key (jf_...)',
    })
    .build();
  SwaggerModule.setup('api/docs', app, () => SwaggerModule.createDocument(app, docs), {
    jsonDocumentUrl: 'api/docs/openapi.json',
  });

  return app;
}
