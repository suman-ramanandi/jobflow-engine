import type { Provider } from '@nestjs/common';
import { PrismaClient, withApplicationName, withTenantIsolation } from '@jobflow/db';
import { ENV, type Env } from '../config/env';

/**
 * Injection token and type for the API's Prisma client. Inside a tenant context (set per
 * request by TenantContextInterceptor) its queries run under row-level security.
 */
export abstract class PrismaService extends PrismaClient {}

export const prismaProvider: Provider = {
  provide: PrismaService,
  inject: [ENV],
  useFactory: async (env: Env) => {
    const client = new PrismaClient({
      datasourceUrl: withApplicationName(env.DATABASE_URL, 'jobflow-api'),
      log: ['warn'],
    });
    await client.$connect();
    return withTenantIsolation(client);
  },
};
