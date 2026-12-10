# 0010: Postgres row-level security under the application scoping

## Context

[0005](0005-tenant-isolation.md) puts tenant isolation in application code. One query
that forgets `tenantScope(principal)` would return another organization's rows, and
nothing underneath would stop it.

## Decision

Enable row-level security on the tenant-owned tables (`Application`, `ApiKey`, `Queue`,
`Job`, `JobExecution`, `JobEvent`, `Schedule`, `AuditLog`, `IdempotencyRecord`,
`Invitation`, and read-only on `Worker`). Policies apply to one role, `jobflow_tenant`,
and compare `organizationId` with the transaction setting `jobflow.organization_id`.

The services keep a single connection string. API requests that carry a principal run in
a tenant context (an `AsyncLocalStorage` set by `TenantContextInterceptor`). Inside it,
the Prisma client wraps every query, and every interactive transaction, in a transaction
that starts with:

```sql
SELECT set_config('role', 'jobflow_tenant', true),
       set_config('jobflow.organization_id', $1, true);
```

Both settings are transaction-local, so a pooled connection goes back to the pool as the
owner role with no organization set.

Everything else (worker, scheduler, migrations, login and registration, API key lookup
in the auth guard, the outbox relay, WebSocket fan-out) runs as the table owner, which
the policies don't apply to. Those paths read across tenants by design.

Two signed-in endpoints opt out with `@CrossTenant()` because they write to an
organization other than the caller's current one: creating an organization and accepting
an invitation. Both check access themselves.

## Alternatives

- **A second login role and connection pool for the API.** Clearer in `pg_stat_activity`,
  but every deployment would have to provision and rotate another credential, and the
  API would still need the owner pool for its cross-tenant paths.
- **`FORCE ROW LEVEL SECURITY` with a bypass flag.** Puts the worker and scheduler under
  policies they would always bypass, for no gain.

## Gotcha

Prisma queries are lazy: they run when awaited. `asTenant(id, () => prisma.job.findMany())`
returns the query unstarted, and if the caller awaited it outside the context it would
run without RLS. `asTenant` therefore resolves the result inside the context. Request
handlers are unaffected because they await inside the interceptor's context.

## Consequences

- A forgotten filter on the request path now returns nothing instead of leaking. A
  missing organization setting matches no rows (fails closed).
- `tenantScope` stays. RLS is the net, not the mechanism, and the application filter
  still gives the 404-not-403 behaviour and the per-application scoping of API keys,
  which RLS does not model.
- Each query outside an explicit transaction becomes a short transaction with the
  `set_config` in front (Prisma sends `BEGIN`, both statements and `COMMIT`). The
  benchmark measures the API with this on.
- The migration creates the `jobflow_tenant` role, so the migrating user needs
  `CREATEROLE` (the Postgres superuser in the Compose setup has it; on a managed
  database use the admin user for migrations).
- Raw SQL (`$queryRaw`) is not wrapped. The API doesn't use it; if it starts to, it has to
  run inside `prisma.$transaction(...)` to get the tenant context.
