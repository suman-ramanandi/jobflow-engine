import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

export type TransactionClient = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

export function createPrismaClient(url = process.env.DATABASE_URL): PrismaClient {
  return new PrismaClient({
    datasourceUrl: url,
    log: process.env.PRISMA_LOG_QUERIES === 'true' ? ['query', 'warn', 'error'] : ['warn', 'error'],
  });
}
