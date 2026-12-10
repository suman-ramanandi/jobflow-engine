import './env';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { PrismaClient } from '@jobflow/db';
import IORedis from 'ioredis';

/**
 * Brings the test database up to the latest migration and empties it, plus the test
 * Redis DB. Refuses to touch a database whose name doesn't end in _test.
 */
export default async function globalSetup(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL as string;
  const dbName = new URL(dbUrl).pathname.slice(1);
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Integration tests wipe their database; "${dbName}" doesn't look like a test database`,
    );
  }

  execSync('npx prisma migrate deploy', {
    cwd: resolve(__dirname, '../../../packages/db'),
    env: { ...process.env, DATABASE_URL: dbUrl },
    stdio: 'pipe',
  });

  const prisma = new PrismaClient({ datasourceUrl: dbUrl });
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length) {
    await prisma.$executeRawUnsafe(
      `TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(', ')} CASCADE`,
    );
  }
  await prisma.$disconnect();

  const redis = new IORedis(process.env.REDIS_URL as string);
  await redis.flushdb();
  redis.disconnect();
}
