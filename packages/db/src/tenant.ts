import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Row-level security support (see the row_level_security migration).
 *
 * Code that runs on behalf of one organization does so inside `asTenant()`. While that is
 * active, every query from a client wrapped with `withTenantIsolation()` runs in a
 * transaction that first switches to the `jobflow_tenant` role and sets the organization;
 * Postgres then hides other organizations' rows. Both settings are transaction-local, so
 * nothing is left behind on the pooled connection.
 *
 * Outside `asTenant()` the client behaves exactly like the plain one.
 */
const tenant = new AsyncLocalStorage<{ organizationId: string; inTransaction: boolean }>();

/**
 * Prisma queries are lazy: they run when awaited, not when called. Resolving `fn`'s result
 * inside the context makes `asTenant(id, () => prisma.job.findMany())` behave.
 */
export function asTenant<T>(organizationId: string, fn: () => T | PromiseLike<T>): Promise<T> {
  return tenant.run({ organizationId, inTransaction: false }, async () => fn());
}

/** Synchronous form, for callers that manage their own async boundary (an Observable). */
export function runInTenant<T>(organizationId: string, fn: () => T): T {
  return tenant.run({ organizationId, inTransaction: false }, fn);
}

export function currentTenant(): string | undefined {
  return tenant.getStore()?.organizationId;
}

const enterTenant = (client: Pick<PrismaClient, '$executeRaw'>, organizationId: string) =>
  client.$executeRaw`SELECT set_config('role', 'jobflow_tenant', true), set_config('jobflow.organization_id', ${organizationId}, true)`;

export function withTenantIsolation(base: PrismaClient): PrismaClient {
  const extended = base.$extends({
    query: {
      $allModels: {
        async $allOperations({ args, query }) {
          const store = tenant.getStore();
          // Queries on an interactive transaction's client don't come through here, but
          // be explicit: inside one, the context is already set.
          if (!store || store.inTransaction) return query(args);
          const [, result] = await base.$transaction([
            enterTenant(base, store.organizationId),
            query(args) as Prisma.PrismaPromise<unknown>,
          ]);
          return result;
        },
      },
    },
    client: {
      $transaction(arg: unknown, options?: unknown) {
        const store = tenant.getStore();
        if (store && Array.isArray(arg)) {
          throw new Error('Use an interactive transaction for tenant-scoped work');
        }
        if (!store) {
          return (base.$transaction as (a: unknown, o?: unknown) => Promise<unknown>)(arg, options);
        }
        const fn = arg as (tx: unknown) => Promise<unknown>;
        return base.$transaction(
          async (tx) => {
            await enterTenant(tx, store.organizationId);
            return tenant.run({ ...store, inTransaction: true }, () => fn(tx));
          },
          options as Parameters<PrismaClient['$transaction']>[1],
        );
      },
    },
  });
  // Same surface as PrismaClient for everything the services use; only query behaviour
  // differs.
  return extended as unknown as PrismaClient;
}
