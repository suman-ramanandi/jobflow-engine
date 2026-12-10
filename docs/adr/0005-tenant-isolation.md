# 0005: Row-level tenant scoping in the application

## Context

Many organizations share one database. A missed filter is a data leak.

## Decision

Every tenant-owned table has `organizationId` (and `applicationId` where it applies).
The auth guard turns every request into a `Principal`, and services build their
`where` clauses from `tenantScope(principal)`, which always includes the organization
and, for API keys, the application. Lookups by id are `findFirst({ id, ...scope })`,
never `findUnique({ id })`, so a foreign id is a 404, not a 403. Integration tests
try cross-tenant access on every resource type.

## Consequences

- Cheap and portable; no database roles per tenant.
- It relies on discipline. Postgres row-level security would be a stronger second line
  and is worth adding if the codebase grows many contributors.
