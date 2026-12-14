# Security audit

Scope: authentication, authorization, tenant isolation, API keys, WebSocket, the
dashboard's token handling, container and CI configuration. Baseline `b6b6571`,
fixes in the same branch. Severities as defined in
[ENGINEERING_AUDIT.md](ENGINEERING_AUDIT.md). "Verified" means a test in the repository
exercises it and was run; "by reading" means it was checked in the code only.

## Summary

No cross-tenant data read or write was found. Tenant scoping is consistent and
tested. The real problems were about **time**: an access token kept a role for up to
15 minutes after it changed, and a race let an organization lose its last owner. Both
are fixed with tests. The remaining items are hardening.

| Id  | Severity | Status | Finding                                                          |
| --- | -------- | ------ | ---------------------------------------------------------------- |
| S1  | Medium   | Fixed  | Demoted or removed members kept their rights until token expiry  |
| S2  | Medium   | Fixed  | Concurrent owner demotions could leave an organization ownerless |
| S3  | Low      | Fixed  | Shared workers exposed other tenants' queue ids                  |
| S4  | Low      | Fixed  | Idempotency-Key header not length-checked                        |
| S5  | Medium   | Open   | Open WebSocket outlives a membership removal (up to 15 min)      |
| S6  | Low      | Fixed  | Shared worker metadata and status events visible to every tenant |
| S7  | Low      | Open   | No Content-Security-Policy on the dashboard                      |
| S8  | Low      | Open   | CI token permissions not restricted; actions pinned by tag       |
| S9  | Low      | Fixed  | Two tabs refreshing at once log the user out                     |
| S10 | Info     | Open   | Redis has no password; relies on the private compose network     |

## Fixed

### S1. Stale role in access tokens (Medium)

- **Evidence:** `AuthGuard` used `role` from the JWT. `removeMember` revoked refresh
  tokens only.
- **Reproduce:** add a member as DEVELOPER, get their token, demote to VIEWER, submit a
  job with the old token. On `b6b6571`: 201.
- **Fix:** `9918985`. `currentMembership()` loads the membership by its unique
  `(organizationId, userId)` index on every user request and on the WebSocket
  handshake. Missing membership is 401; the role used is the current one.
- **Verified:** `applies a demotion or removal to tokens that were issued before it`
  (403 after demotion, 401 after removal). Fails on `b6b6571`.
- **Cost:** one indexed lookup per user request. API keys already did one.

### S2. Last-owner race (Medium)

- **Evidence:** owner count and role update were separate statements without a lock.
- **Reproduce:** two owners demote each other concurrently. On `b6b6571`: both 200,
  zero owners left, 3 of 3 runs. Recovering needs direct database access.
- **Fix:** `4a7f52e`. `SELECT ... FOR UPDATE` on the organization row inside the
  transaction that counts and updates.
- **Verified:** `keeps one owner when two owners demote each other at the same time`.

### S3. Shared worker queue ids (Low)

- **Evidence:** `WorkersController` returned `queueIds` of `organizationId = null`
  workers unfiltered; queue ids are UUIDs, so this disclosed other tenants' queue
  identifiers and that they share infrastructure, not their data.
- **Fix:** `0845bff`, filtered to the caller's queues.
- **Verified:** `does not show other tenants' queues on a shared worker`.

### S4. Idempotency-Key header (Low)

- **Evidence:** the header bypassed the DTO's 255-character limit; a 3,000-character
  key was accepted on `b6b6571`. Unbounded keys go into a unique B-tree index.
- **Fix:** `51b98fd`. **Verified:** `validates the Idempotency-Key header like the body
field`.

## Open

### S5. WebSocket after removal (Medium)

The handshake now checks membership, but an already-open socket stays in the
organization's room until its token expires (`auth_expired` timer, at most 15
minutes). Recommendation: when a membership changes, publish on a Redis channel; every
API instance disconnects that user's sockets for that organization. Roughly 30 lines in
`events.gateway.ts` and `organizations.service.ts`.

### S6. Shared workers (Low)

Workers without an organization are shared infrastructure. Every tenant sees their
name, hostname, pid, CPU, memory and job counters, and `worker.*` events with
`organizationId = null` are sent to every connected socket. It reveals load, not data.
Recommendation: show shared workers to tenants only as aggregate capacity.

Fixed: the workers API now returns a shared worker as "Shared worker" with no hostname
or pid, no CPU, memory or lifetime counters, and `activeJobs` counting only the
caller's own jobs on it. Org-less `worker.*` events reach sockets with the name and
hostname removed. Verified by `shows a shared worker only as anonymous capacity`
(integration) and `events.gateway.spec.ts` (unit).

### S7. Dashboard CSP (Low)

The API sets a CSP through helmet; nginx serves the Angular app without one. The app
keeps the access token in memory, so an XSS would still be able to act as the user.
Angular escapes bindings and no `innerHTML` or `bypassSecurityTrust*` is used (checked
with grep), so this is defence in depth. Recommendation: `default-src 'self'` with a
hash for the inline theme script in `index.html`, `connect-src 'self'` for the API and
socket.

### S8. CI supply chain (Low)

`ci.yml` has no `permissions:` key, so jobs get the repository's default token scope.
Third-party actions are pinned to major tags (`@v4`, `@v6`), which can move.
`pnpm audit --prod --audit-level high` runs on every PR and reported nothing on
2026-12-10. Recommendation: `permissions: { contents: read }` at the top, pin actions
to commit SHAs, add Renovate or Dependabot for actions and npm.

### S9. Concurrent refresh (Low)

Two tabs refreshing with the same cookie at the same moment: the second presents a
token that was just rotated, which is treated as reuse and revokes the family (by
reading `auth.service.ts`; within one tab refreshes are single-flight). It fails safe
(logout), not open. Recommendation: accept the previous token for a few seconds and
return the same successor.

Fixed in the final audit (A12). Only hashes are stored, so the same successor can't be
returned; instead a token rotated less than 10 s ago, presented by the same user agent
while its successor is still live, gets a sibling token in the same family. Anything
else is still treated as reuse. Tests: `apps/api/test/refresh-race.int-spec.ts`.

### S10. Redis authentication (Info)

Redis runs without `requirepass` and is not published to the host; only the
containers on the compose network reach it. Anyone on that network can read job ids
and inject BullMQ jobs, but payloads stay in Postgres and a forged job id that has no
row is skipped by the claim. Recommendation for production: Redis ACL user and TLS.

## Verified controls

| Control                                                                                                                                      | How                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Passwords hashed with scrypt N=2^17, r=8, p=1, 16-byte salt; params stored with the hash                                                     | `password.spec.ts`                                                        |
| Login returns the same error for unknown email and wrong password                                                                            | `auth.int-spec.ts`                                                        |
| Auth endpoints limited to 10 requests per minute per IP, global limit configurable                                                           | by reading `auth.controller.ts`; hit during this audit's test runs        |
| JWT HS256 with algorithm pinned, `typ: access` checked, secrets at least 32 chars (startup fails otherwise)                                  | by reading `token.service.ts`, `env.ts`                                   |
| Refresh token: 48 random bytes, stored as HMAC, httpOnly, SameSite=Strict, path-scoped, rotated each use, reuse revokes family               | `rotates refresh tokens and revokes the family when an old one is reused` |
| Refresh refused from a foreign Origin                                                                                                        | `refuses refresh from a foreign origin`                                   |
| Logout invalidates the refresh token                                                                                                         | `invalidates the refresh token on logout`                                 |
| Tenant scoping on 12 read/write routes (404 across orgs), list endpoints, job submission to foreign queues, organization switching           | `tenant-isolation.int-spec.ts`                                            |
| API keys: SHA-256 of a 256-bit secret, prefix lookup, shown once, revocation immediate, scoped to one application, refused on user endpoints | `tenant-isolation.int-spec.ts`, `api-key-crypto.spec.ts`                  |
| Role checks (viewer can't write, developer can't manage members or delete apps)                                                              | `enforces roles`                                                          |
| WebSocket rejects missing or invalid tokens; sockets only join their org room                                                                | `refuses WebSocket connections without a valid token`, by reading         |
| `/metrics/prometheus` blocked at nginx, optional bearer token compared in constant time                                                      | by reading `default.conf`, `metrics.controller.ts`                        |
| Audit log for auth, membership, key, queue and schedule changes                                                                              | `records audit entries for sensitive changes`                             |
| Payload size limit                                                                                                                           | `rejects oversized payloads`                                              |
| Containers run as non-root; secrets required by compose; Postgres and Redis not published                                                    | by reading `server.Dockerfile`, `docker-compose.yml`                      |
| `.env` excluded from the Docker build context and from git                                                                                   | by reading `.dockerignore`, `.gitignore`                                  |
| No known vulnerable production dependencies                                                                                                  | `pnpm audit --prod` on 2026-12-10                                         |

## Not covered

No penetration test, fuzzing or dependency licence review. TLS termination is assumed
to happen in front of nginx (`COOKIE_SECURE=true` must be set there; the default is
`false` for local HTTP).
