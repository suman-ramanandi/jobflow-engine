# Interview guide

How to present JobFlow to senior backend interviewers and defend it under questioning.
Every claim here is backed by code and a test in this repository; the audit documents
say which. When a question touches something that is not verified, say so: that is
stronger than a confident guess.

## The two-minute version

JobFlow is a multi-tenant background job platform: a NestJS API, horizontally scaled
workers, a scheduler, and an Angular dashboard. Postgres is the system of record for
every job, attempt and event; Redis (BullMQ) is only the delivery mechanism and can be
rebuilt from Postgres. Delivery is at-least-once, and the system makes duplicates
harmless where it can: idempotency keys on submission, a guarded claim, and outcome
writes fenced to the current claim. State changes and their events commit together
through a transactional outbox, so the live dashboard never shows something that
didn't happen.

## Design decisions and the trade-off behind each

| Decision                                                  | Why                                                                                     | What it costs                                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Postgres as source of truth, Redis as transport           | Durable history, SQL queries for the dashboard, Redis loss is survivable                | Every job costs about 20 Postgres statements; Postgres is the throughput ceiling |
| Commit first, enqueue second                              | A job is never in Redis without a row; a crash in between is repaired by the reconciler | Up to 30 s delay for a job whose enqueue failed                                  |
| At-least-once delivery                                    | Exactly-once across a network is not achievable without the handler's cooperation       | Handlers must be idempotent                                                      |
| Claim plus fenced outcome writes                          | BullMQ locks expire; a frozen worker can wake up late                                   | A late run's result is discarded, though its side effects already happened       |
| Transactional outbox                                      | Events and state can't disagree                                                         | Extra write per transition; one relay drains at a time                           |
| Opaque refresh token in an httpOnly cookie, JWT in memory | XSS can't steal a long-lived credential; refresh reuse is detectable                    | Two tabs refreshing at once log out                                              |
| Membership read on every user request                     | Role changes apply immediately                                                          | One indexed query per dashboard request                                          |
| API keys bound to one application                         | Blast radius of a leaked key is one app's queues                                        | Services that span apps need several keys                                        |

## Questions you should expect, with answers

**"What happens if a worker crashes after doing the work but before recording it?"**
BullMQ's lock expires, the stalled check moves the job back to waiting, the row goes
to `STALLED`, and another worker runs it again. The first execution stays in history as
`STALLED` and the attempt isn't double-counted. Test: `recovers a job from a worker that
was killed mid-execution` (it SIGKILLs a real child process). So the handler runs
twice; that's why handlers must be idempotent, for example by keying side effects on
the job id.

**"Two workers end up with the same job. What stops them corrupting state?"**
Normally BullMQ gives a job to one worker. After a lock loss two can run it. The claim
stamps `workerId` and `startedAt`; completion and failure writes match on both, so only
the current claim can record an outcome. The audit found this missing and fixed it;
two tests reproduce the frozen-worker case.

**"Redis is wiped. What do you lose?"**
Nothing durable. The scheduler checks a marker key every 15 s; when it's gone, one
instance rebuilds job schedulers, queue pause/concurrency/rate limits and re-enqueues
every unfinished job Redis no longer has. Jobs that were mid-run run again; live events
during the outage don't reach open browsers. Partial loss through eviction is not
detected, so Redis must run with `noeviction` and AOF. Be upfront that this recovery
was added during the audit, after finding the original reconciler only covered jobs
that had never been enqueued.

**"Postgres goes down while jobs are running."**
At claim time the worker puts the job back as delayed without spending an attempt.
After a handler succeeds, the worker retries the write for up to two minutes. Past that
BullMQ reruns the job, and if no attempts remain the abandoned-job sweep dead-letters
it as `outcome_not_recorded` rather than leaving it `ACTIVE`. Tested by killing the
worker's connections mid-run and by injecting connection errors at completion.

**"Two schedulers fire the same cron tick."**
BullMQ hands each tick to one consumer, and the job it creates uses the idempotency key
`schedule:<id>:<tick>`, so even a duplicate tick creates one job. Test fires the same
tick through two runners concurrently: one `fired`, one `duplicate`.

**"A client retries a POST after a timeout."**
The idempotency record is written in the same transaction as the job, with a unique
constraint on `(applicationId, key)`. Concurrent duplicates race on that constraint and
the loser returns the winner's job. Same key with a different body is 409. The SDK
generates a key for every create so its own retries are safe. Test: 8 concurrent
submissions produce one job.

**"How do you prevent one tenant reading another's data?"**
Every query goes through `tenantScope(principal)`, which returns the organization and,
for API keys, the application. Records from another tenant are 404, not 403, so ids
can't be probed. Tested across 12 routes plus list endpoints; WebSocket sockets join
only their organization's room (by reading, plus the auth test for the handshake).

**"How does refresh token rotation work and what if a token is stolen?"**
Each refresh swaps the token for a new one in the same family with a conditional
update, so two concurrent uses can't both succeed. Presenting a token that was already
rotated means someone else has it: the whole family is revoked. Stored as an HMAC, so a
database leak can't mint sessions.

**"Where would this fall over first at scale?"**
Postgres writes per job, then the dashboard's aggregate queries, which scan a tenant's
history (82 to 115 ms at 500k jobs). Show the table in
[SCALABILITY_AUDIT.md](SCALABILITY_AUDIT.md), then the fixes: counters table,
partitioning by month, trigram index for search, sharding the outbox relay.

**"What would you do differently?"**
Treat the broker as rebuildable from day one (it was claimed but not implemented);
fence outcome writes from the start; write the failure tests before the happy-path
ones, because every real bug the audit found was in a scenario that had no test.

## Things to say before they find them

- Delivery is at-least-once, not exactly-once. Say it first.
- An open WebSocket keeps receiving events for up to 15 minutes after its user is
  removed.
- Shared workers' load and hostnames are visible to every tenant.
- The dashboard has no automated tests and there's no browser E2E in CI.
- No tracing yet, only metrics and structured logs.

## Live demo script (about 5 minutes)

1. `docker compose up -d`, open the dashboard, log in as the demo user.
2. Submit a few jobs with the SDK example; watch them move through the live view.
3. Submit a job that always fails; show the retries with backoff and the dead letter
   entry with its reason, stack and every attempt.
4. Retry it from the dead letter view after "fixing" the handler.
5. Run `docker compose exec redis redis-cli FLUSHALL`, wait 15 s, show the scheduler
   log "Broker state rebuilt" and the waiting jobs completing.
6. Show `docs/audit/ENGINEERING_AUDIT.md` and one test that reproduces a fixed bug.

## Numbers worth remembering

- 110 automated tests: 48 unit, 62 integration and system against real Postgres and
  Redis.
- 9 bugs found and fixed in the audit, each with a new test. For 7 the test was run
  against the old code and failed; the other 2 (Redis rebuild, shared worker queue ids)
  were confirmed by reading.
- Job list stays around 1 ms at 500k jobs per tenant (keyset pagination on a covering
  index).
- Redis wipe recovered in one check interval, 15 s by default.
