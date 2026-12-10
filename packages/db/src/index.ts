import { PrismaClient } from '@prisma/client';

export * from '@prisma/client';

export type TransactionClient = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'
>;

/**
 * `applicationName` shows up in pg_stat_activity, which makes it obvious which
 * service holds which connections.
 */
export function createPrismaClient(
  url = process.env.DATABASE_URL,
  applicationName?: string,
): PrismaClient {
  // Query errors are thrown to the caller, who logs them with context; logging them here too
  // just duplicates noise (and expected unique-constraint races).
  return new PrismaClient({
    datasourceUrl: url && applicationName ? withApplicationName(url, applicationName) : url,
    log: process.env.PRISMA_LOG_QUERIES === 'true' ? ['query', 'warn'] : ['warn'],
  });
}

export function withApplicationName(url: string, name: string): string {
  const parsed = new URL(url);
  if (!parsed.searchParams.has('application_name'))
    parsed.searchParams.set('application_name', name);
  return parsed.toString();
}
export * from './tenant';
