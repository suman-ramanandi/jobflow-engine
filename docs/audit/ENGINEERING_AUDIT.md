# Engineering audit

Audit of JobFlow Engine at `main` = `b6b6571`, done on 2026-12-10. The code was read
directly; README, BUILD_PROGRESS and the ADRs were treated as claims to check, not as
evidence. Every bug listed as fixed has a test that was run against the original code
and against the fix. Where that wasn't possible it says so.

Companion documents: [SECURITY_AUDIT.md](SECURITY_AUDIT.md),
[SCALABILITY_AUDIT.md](SCALABILITY_AUDIT.md), [INTERVIEW_GUIDE.md](../INTERVIEW_GUIDE.md).

## How it was checked

- Environment: Linux container, Node 22, Postgres 16 and Redis 7 running locally, the
  repository's own Jest suites. No Docker daemon was available, so images were not
  built here (CI builds them and boots the stack on every PR).
- Baseline on `b6b6571`: `pnpm build` clean, 98 tests passing (48 unit, 28 API
  integration, 22 system).
- After the fixes: `pnpm format:check`, `pnpm build`, `pnpm lint`, `pnpm typecheck`
  clean; 110 tests passing (48 unit, 31 API integration, 31 system). `pnpm audit --prod`
  reports no known vulnerabilities.
- To show a test reproduces its bug, the fixed file was swapped back to its `b6b6571`
  version, the test run, and the file restored.
- Query plans were measured with `EXPLAIN ANALYZE` on a tenant seeded with 500,000 jobs
  and 500,000 executions (see the scalability audit).

Severity: **High** = data loss, a stuck job or a cross-tenant leak that can happen in
normal operation. **Medium** = wrong behaviour that needs a specific but realistic
sequence. **Low** = edge case, hardening or information exposure with little impact.

## Findings fixed in this audit

### F1. A stale worker could overwrite the result of the worker that took over (High)

**Evidence.** `apps/worker/src/processor.ts` lets a claim succeed when the row is
already `ACTIVE` (`CLAIMABLE` includes it, which is needed so a stalled job can be
picked up again). `complete()` and `fail()` only checked `status = 'ACTIVE'`. A worker
that froze past its lock (GC pause, CPU starvation, network partition to Redis) keeps
running its handler while BullMQ gives the job to a second worker. Whichever finished
last won: the stale run could write its result over the newer one, or flip a job that
the new owner was still running to `RETRYING`.

**Reproduction.** Two `JobProcessor`s against the same row: the first holds its
handler open, the second claims and completes, then the first finishes.
Tests: `a worker that lost its claim › does not overwrite the result of the worker that
took the job over` and `› does not mark a job for retry while the new owner is still
running it` in `tests/system/failures.int-spec.ts`.

**Fix** (`4f326ad`). Outcome writes now match the claim they belong to:
`{ id, status: 'ACTIVE', workerId, startedAt }`. A late result is logged and dropped
(`{ superseded: true }`). Execution rows are updated only while still `RUNNING`.

**Verification.** Both tests fail on `b6b6571` and pass on the fix.

**Remaining risk.** Delivery is at-least-once by design: the stale handler still ran.
Handlers with side effects must be idempotent (ADR 0004 says this).

### F2. Losing Redis data lost queued jobs, schedules and queue limits (High)

**Evidence.** The architecture notes claimed a wiped Redis is rebuilt from Postgres.
The code did not do that:

- `reconcileEnqueue` only looks at rows with `enqueuedAt IS NULL`. A job that was
  enqueued and then lost with Redis keeps `enqueuedAt` set and stays `WAITING` forever.
- The maintenance job schedulers (reconcile, sweep, sync, retention) are created in
  Redis once, at scheduler start-up. After a flush none of them ever runs again, so not
  even `sync-schedules` comes back. Every cron schedule stops until someone restarts
  the scheduler.
- Queue pause, global concurrency and rate limits live only in Redis and were never
  reapplied. A paused queue silently resumes after a flush.

**Reproduction.** Submit a job with no worker running, create a schedule, `FLUSHDB`,
start a worker. On `b6b6571` there is no code path that re-enqueues the job or restores
the schedulers (verified by reading; the new test exercises a module that does not
exist on the old code, so it cannot be run there).

**Fix** (`94c9ed0`). `apps/scheduler/src/broker-repair.ts`. The scheduler writes a
marker key, `jobflow:broker-epoch`, and checks it every 15 s from a plain `setInterval`
(a BullMQ scheduler would be wiped along with everything else). When it is missing,
one instance takes a Redis lock and rebuilds schedulers, queue state and every
unfinished job that BullMQ reports as `unknown`. An interrupted attempt is not counted
twice: `bullJobOptions` now subtracts attempts already used and passes the offset in
the job data. A new `sweep-abandoned` maintenance task handles `ACTIVE` rows past their
timeout whose BullMQ job is gone (re-enqueue) or already finished (dead-letter, see F3).

**Verification.** `when Redis loses its data › rebuilds queued jobs, queue limits and
schedules after a FLUSHDB` passes: after the flush the job's BullMQ state is `unknown`;
after `check()` the queue's global concurrency is back to 7, the schedule's job
scheduler exists, and the job completes with `attempts = 1`. A second `check()` is a
no-op. `› re-runs a job whose worker died and whose BullMQ entry is gone` passes.

**Remaining risk.** Partial loss (eviction, a corrupt AOF) is not detected; the marker
only catches a full wipe. `docker-compose.yml` sets `noeviction` and AOF, which is
required, not optional. The rebuild does one Redis round trip per unfinished job (see
scalability audit).

### F3. A Postgres outage after a job succeeded was booked as a failure (Medium)

**Evidence.** In `process()`, `complete()` ran inside the same `try` as the handler.
`withDbRetry` gave up after 6 attempts (about 8 s). The error then fell into the
`catch` and was treated as the handler failing: a wasted attempt, a rerun of work that
had already succeeded, and on the last attempt a job that BullMQ marks failed while
the row stays `ACTIVE` forever (the `fail()` write fails too).

**Reproduction.** A `PrismaClient` proxy whose `$transaction` throws `P1001` six times
right after the handler returns. Test: `a worker that lost its claim › keeps a
successful result when Postgres is briefly down at completion`.

**Fix** (`4f326ad`). The handler result is captured first; recording it happens after
the `try`, with a time budget (`outcomeRetryMs`, default 120 s) instead of a fixed
retry count. If the budget runs out the worker throws a distinct error so BullMQ
retries, and if that was the last attempt `sweep-abandoned` dead-letters the row with
`outcome_not_recorded` instead of leaving it `ACTIVE`.

**Verification.** Test fails on `b6b6571` ("Received promise rejected instead of
resolved") and passes on the fix: handler ran once, job `COMPLETED`, one `SUCCEEDED`
execution. `when Redis loses its data › dead-letters a job that BullMQ finished but
Postgres never heard about` covers the last-attempt case.

### F4. Demoted or removed members kept their old rights for up to 15 minutes (Medium)

**Evidence.** `AuthGuard` trusted the `role` claim in the access token and never
looked at the membership. Removing a member revoked their refresh tokens but not the
access token in hand.

**Reproduction.** Test `applies a demotion or removal to tokens that were issued before
it` in `apps/api/test/tenant-isolation.int-spec.ts`.

**Fix** (`9918985`). The guard and the WebSocket handshake read the membership row
(one unique-index lookup) and use its current role; no row means 401.

**Verification.** Fails on `b6b6571` ("expected 403, got 201" after the demotion),
passes on the fix.

**Remaining risk.** An already-connected WebSocket keeps receiving the organization's
events until its token expires (at most 15 minutes). See the security audit.

### F5. Two owners demoting each other left the organization with no owner (Medium)

**Evidence.** `assertNotLastOwner` counted owners outside any transaction or lock, then
the update ran separately. Two concurrent demotions both counted two owners.

**Reproduction.** Test `keeps one owner when two owners demote each other at the same
time`.

**Fix** (`4a7f52e`). The check and the change run in one transaction that first takes
`SELECT ... FOR UPDATE` on the organization row, serialising owner changes per
organization.

**Verification.** On `b6b6571` both requests returned 200 and the organization had
zero owners, 3 runs out of 3. On the fix exactly one succeeds and one owner remains.

### F6. Retrying a job right after cancelling it mid-run could strand it (Medium)

**Evidence.** `resetAndEnqueue` reset the row to `WAITING`, then tried to remove the
old BullMQ job and ignored failure. While the worker still holds the lock, removal
fails, and BullMQ's `add` with an existing job id is a silent no-op. Result: row
`WAITING` with `enqueuedAt` set, nothing in Redis, and the reconciler skips it.

**Reproduction.** Test `refuses to retry a job until its worker has let go of it`
holds the BullMQ job with a manual worker, cancels, retries.

**Fix** (`51b98fd`). Remove the BullMQ job first; if it is still locked, return 409
("still stopping on its worker; retry in a moment") and leave the row as it was.

**Verification.** On `b6b6571` the retry is accepted and the test does not pass (the
run then hangs on the test's open Redis connection and was killed by the timeout).
Passes on the fix. With F2 in place, `sweep-abandoned` does not cover this case
because the row is `WAITING`, so the API-side fix is what matters.

### F7. An idempotency key pointing at a deleted job blocked the key for 24 hours (Low)

**Evidence.** `IdempotencyRecord` has no foreign key to `Job`. After `DELETE /jobs/:id`
the record pointed at nothing; `findIdempotentJob` returned null, the insert of a new
record then hit the unique constraint, and the retry path found the same dangling
record and rethrew.

**Fix** (`51b98fd`). A record whose job is missing is deleted and the key treated as
free. Expired records are deleted with `deleteMany` so concurrent cleanup can't throw.

**Verification.** `frees an idempotency key once its job is deleted` fails on
`b6b6571`, passes on the fix.

### F8. The Idempotency-Key header skipped validation (Low)

**Evidence.** The body field is limited to 1 to 255 characters by its DTO; the header
was passed through unchecked. A 3,000-character header returned 201 on `b6b6571`.
Postgres B-tree entries are limited to about 2.7 kB, so a long enough incompressible
key would turn into a 500; that was not reproduced (the test key compressed well).

**Fix** (`51b98fd`). Same rule for the header, 400 otherwise.

**Verification.** `validates the Idempotency-Key header like the body field` fails on
`b6b6571` (201), passes on the fix.

### F9. Shared workers exposed other tenants' queue ids (Low)

**Evidence.** Workers with `organizationId = null` are visible to every tenant, and
`GET /workers` returned their full `queueIds`, which include other organizations'
queues.

**Fix** (`0845bff`). For shared workers the list is filtered to the caller's queues.

**Verification.** `does not show other tenants' queues on a shared worker` (now part of `shows a shared worker only as anonymous capacity`) passes. It
was not run against the old code; the old controller returned the column unfiltered.

### F10. The dashboard throughput chart scanned every execution (Low, performance)

**Evidence and fix** (`724c4d3`). The metrics queries filter `JobExecution` by
`finishedAt`, which had no index. Added `(organizationId, finishedAt)`. On 500k
executions the 24-hour chart query went from 170 ms (sequential scan) to 52 ms, the
1-hour window to 2 ms. `prisma migrate diff` reports no drift.

### Documentation corrections (`31c2a8c`)

`docs/architecture/README.md` claimed a Redis wipe was recovered by the reconciler,
that a job "can't be recorded as running twice", that a Postgres outage mid-job moves
the job back to delayed "rather than losing the result", and that outbox events are
published "if and only if" the change committed. The first three were false on
`b6b6571`; the last is at-least-once. All four now describe what the code does,
including the remaining limits.

## Open findings (documented, not fixed)

| Id  | Severity | Finding                                                                                                                  | Recommendation                                                                                               |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| O1  | Medium   | A connected WebSocket keeps receiving events after its user is removed, until token expiry (max 15 min).                 | Publish a `membership.changed` message and disconnect matching sockets, or re-check membership every minute. |
| O2  | Medium   | Overview and queue health counts scan all of a tenant's jobs (`GROUP BY status`): 82 ms at 500k, linear growth.          | Maintain per-queue counters, or cache the overview for a few seconds per org.                                |
| O3  | Low      | Name search with no match sequentially scans the tenant's jobs (139 ms at 500k).                                         | `pg_trgm` GIN index on `name`, or restrict search to prefix match.                                           |
| O4  | Low      | Refresh from two tabs at once trips reuse detection and logs the user out (by reading `auth.service.ts`).                | Fixed later: 10 s grace window for the same browser (SECURITY_AUDIT S9).                                     |
| O5  | Low      | Shared worker hostname, pid, load and counters are visible to all tenants; their status events go to every organization. | Fixed later: shared workers are anonymous capacity (SECURITY_AUDIT S6).                                      |
| O6  | Low      | Dashboard is served without a Content-Security-Policy (the API has one via helmet).                                      | Add a CSP in nginx with a hash for the inline theme script.                                                  |
| O7  | Low      | CI has no `permissions:` block, actions are pinned by tag rather than SHA, no Dependabot/Renovate.                       | `permissions: contents: read`, pin actions by SHA, add Renovate.                                             |
| O8  | Low      | Partial Redis data loss is not detected (only a full wipe is).                                                           | Keep `noeviction` + AOF; alert on `evicted_keys > 0`.                                                        |
| O9  | Low      | No automated tests for the Angular dashboard and no browser E2E.                                                         | Playwright smoke test (login, submit job, see it complete) in the docker CI job.                             |
| O10 | Info     | No tracing (OpenTelemetry); metrics and logs only.                                                                       | OTel spans for submit, claim, handler, outcome write.                                                        |

## The eight failure scenarios

| Scenario                                                    | Result                                                                                                                                                                                                                                                        | Evidence                                                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Worker crashes after running a task but before recording it | Job runs again on another worker (at-least-once); first execution marked `STALLED`; the attempt is not double-counted. Verified.                                                                                                                              | `recovers a job from a worker that was killed mid-execution` (SIGKILL of a child process)                                                        |
| Redis loses all queue data                                  | Was broken (F2). Now rebuilt within about 15 s: jobs, schedules, queue limits. Jobs that were mid-run run again. Verified with `FLUSHDB`, not with a real failover.                                                                                           | `rebuilds queued jobs, queue limits and schedules after a FLUSHDB`, `re-runs a job whose worker died and whose BullMQ entry is gone`             |
| PostgreSQL unavailable during execution                     | Claim: job delayed, no attempt spent. Connections killed mid-run: jobs finish. Outage at completion: result kept for up to 2 min (was broken, F3); longer outages rerun the job or dead-letter it. Verified with `pg_terminate_backend` and injected `P1001`. | `finishes jobs when Postgres connections are terminated mid-run`, `keeps a successful result when Postgres is briefly down at completion`        |
| Two workers attempt the same job                            | BullMQ gives each job to one worker at a time; 60 jobs over 3 workers each ran once. After a lock loss both may run it, but only the current claim records an outcome (was broken, F1). Verified.                                                             | `runs each job once when several workers compete for a queue`, the two `a worker that lost its claim` tests                                      |
| Two scheduler instances run at once                         | One job per tick: the second gets `duplicate` from the idempotency key. Broker repair is guarded by a Redis lock. Verified for ticks; repair lock by reading.                                                                                                 | `creates one job when overlapping scheduler instances handle the same tick`                                                                      |
| Same API request repeated with the same idempotency key     | Same job returned, also for 8 concurrent requests; different payload with the same key is 409. Deleted-job and header-length edge cases were broken (F7, F8). Verified.                                                                                       | `returns the original job for a repeated idempotency key, even under concurrency`, F7 and F8 tests                                               |
| User accesses another tenant's records                      | 404 on 12 cross-tenant routes; lists don't leak; switching into a foreign org refused. Shared worker queue ids leaked (F9). Verified.                                                                                                                         | `tenant-isolation.int-spec.ts`                                                                                                                   |
| API key used outside its application                        | Key is scoped to `organizationId + applicationId` via `tenantScope`; other application's queue in the same org is refused; user-management endpoints refuse keys; revoked key is 401 immediately. Verified.                                                   | `limits an API key to its own application within the same organization`, `keeps API keys off user-management endpoints`, `stops working once...` |

## The seventeen areas

1. **Architecture and module boundaries.** Modular monolith: API, worker and scheduler
   share `packages/db` and `packages/shared`; no app imports another app. Job
   submission, enqueue and backoff live in `shared` so API and scheduler can't drift.
   Sound. The one leak was queue broker limits living only in the API; moved to
   `BullQueueRegistry.applyQueueState` so the scheduler can reapply them.
2. **Authentication, refresh rotation, RBAC.** Rotation and reuse detection (reuse
   revokes the family) are verified by test; that rotation is race-safe (conditional
   `updateMany` on the token row) is by reading. RBAC
   checked by decorator with a rank table. Stale roles in access tokens fixed (F4).
3. **Multi-tenant isolation and IDOR.** Every tenant query goes through
   `tenantScope(principal)`; ids from other orgs return 404, not 403. Verified on 12
   routes. One information leak fixed (F9), one remains (O5).
4. **API keys and idempotency.** Keys are `jf_<prefix>_<secret>`, SHA-256 stored,
   prefix lookup, revocation immediate, scoped to one application. Idempotency is
   checked inside the job transaction with a unique constraint and a race fallback;
   edge cases fixed (F7, F8).
5. **Job lifecycle.** Transitions are guarded `updateMany` calls with a status
   predicate, and each writes a `JobEvent` plus outbox row in the same transaction.
   Outcome fencing added (F1).
6. **Worker concurrency and locking.** BullMQ locks plus the Postgres claim. The lock
   is not a fencing token on its own; the claim (`workerId`, `startedAt`) now is.
7. **Retries and dead letters.** Backoff is a pure function with unit tests (fixed,
   exponential, custom, cap, jitter). Exhausted, permanent, unknown-handler and
   stalled-too-often jobs are dead-lettered with a reason. Verified by system tests.
8. **Scheduler duplicate prevention.** BullMQ job schedulers keyed by schedule id plus
   the idempotency key `schedule:<id>:<tick>`. Verified.
9. **Transactional outbox.** Event rows commit with the state change; one relay drains
   at a time (transaction-level advisory lock, `SKIP LOCKED`). At-least-once to Redis
   pub/sub; documentation corrected.
10. **Redis and Postgres failure recovery.** Was the weakest area (F2, F3). Now covered
    by tests for connection drops, a full flush and write failures at completion.
11. **Indexes and query performance.** Hot paths (job list, dead letter list, claim,
    reconcile) use indexes. Aggregate dashboard queries scan; one index added (F10),
    the rest in the scalability audit.
12. **WebSocket auth and tenant isolation.** JWT in the handshake, membership now
    checked, sockets join only their org room, disconnected at token expiry. O1 open.
13. **Angular dashboard.** Access token only in memory, refresh cookie httpOnly and
    SameSite=Strict, single-flight refresh on 401. No automated tests (O9). The UI was
    exercised by hand on a Windows install during PR #3, not in this audit.
14. **SDK.** Generates an idempotency key per `create` so its own 5xx retries can't
    duplicate jobs; retries only network errors, 429 and 5xx; 5 unit tests plus use in
    every system test.
15. **Docker production configuration.** Single server image, non-root `node` user,
    production-only dependencies, Redis with AOF and `noeviction`, only nginx published
    (Mailpit and Prometheus bound to 127.0.0.1), required secrets enforced by compose.
    Not built in this audit (no Docker daemon); CI builds both images and waits for
    `/ready`.
16. **GitHub Actions and dependencies.** Format, build, lint, typecheck, unit,
    integration against real Postgres and Redis, Docker smoke test, `pnpm audit`.
    Hardening items in O7.
17. **Test quality.** Tests hit real Postgres and Redis rather than mocks, including
    process kills and connection termination. Gaps before this audit were exactly the
    scenarios that failed: no stale-worker, Redis-flush or outcome-write-failure tests.
    Twelve tests added. No dashboard or browser tests (O9).

## Not verified

- Docker images and the compose stack (no daemon here; relies on CI).
- A real Redis failover or Sentinel/Cluster setup; only `FLUSHDB` and `CLIENT KILL`.
- A real Postgres failover; only killed connections and injected `P1001` errors.
- Multiple API instances behind a load balancer (WebSocket fan-out, relay lock).
- Throughput numbers from `scripts/benchmark`; not run in this audit.
- The dashboard in a browser.

## Prioritized improvement plan

1. **Now (done in this PR):** F1 to F10 and the documentation corrections.
2. **Next, small:** O1 (disconnect sockets on membership change), O7 (CI permissions
   and pinning), O6 (dashboard CSP). Each is under a day.
3. **Before real multi-tenant load:** O2 (counters or cached overview), O3 (trigram
   index), batching broker repair with pipelined `getJobState`, and alerting on
   `evicted_keys`, outbox backlog and `outcome_not_recorded` dead letters.
4. **Quality:** Playwright smoke test in the Docker CI job (O9); run the benchmark in CI
   nightly and keep its numbers.
5. **Later:** OpenTelemetry (O10), a refresh grace window (O4), anonymised shared
   workers (O5).
