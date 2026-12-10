# Interview guide

How to present JobFlow to senior backend interviewers and defend it under questioning.
Each claim here points at code, a test or a measurement in this repository. When a
question touches something that isn't verified, say so: that is stronger than a
confident guess.

## The two-minute version

JobFlow is a multi-tenant background job platform: a NestJS API, workers you scale
horizontally, a scheduler, and an Angular dashboard. Postgres is the system of record
for every job, attempt and event; Redis (BullMQ) only moves jobs to workers and can be
rebuilt from Postgres. Delivery is at-least-once, and the system makes duplicates
harmless where it can: idempotency keys on submission, a guarded claim, and outcome
writes fenced to the current claim. State changes and their events commit together
through a transactional outbox. Tenants are isolated in application code and again by
Postgres row-level security, and a job can be traced from the HTTP request into the
worker with OpenTelemetry.

![Dashboard overview](images/overview.png)

## The core design questions

**Why Postgres and Redis, not just one of them?**
They do different jobs. Postgres gives durable history, transactions across the job,
its events and its idempotency record, and SQL for the dashboard (filters, aggregates,
audit log). Redis is good at the thing Postgres is bad at: many workers blocking on a
queue with low latency, delayed jobs, rate limits and locks. A Postgres-only queue
(`SELECT ... FOR UPDATE SKIP LOCKED`) is a real option and simpler to run; it would cost
polling or LISTEN/NOTIFY plumbing and put queue churn on the same database that serves
the dashboard. Redis-only loses history the moment a key expires or the instance is lost.

**Why is Postgres the source of truth?**
Because Redis can be lost, and the business question is always "what happened to job
X?". The order is commit first, enqueue second: a job never exists in Redis without a
row. If the process dies between the two, the scheduler's reconciler enqueues rows that
never made it (every 30 s). If Redis loses everything, a marker key disappears and one
scheduler rebuilds queues, schedules and every unfinished job from Postgres
(ADR 0002, `apps/scheduler/src/broker-repair.ts`).

**Why BullMQ?**
It already solves the hard Redis parts: atomic moves between states in Lua, lock
renewal and stalled-job detection, delayed jobs, global concurrency and rate limits per
queue, and job schedulers for cron. Writing those again would be most of the project.
JobFlow wraps it rather than exposing it: job ids are the Postgres ids, payloads live in
Postgres, and BullMQ's own retries are mapped onto JobFlow's attempt records.

**What is the outbox for?**
Live events (dashboard updates, `job.completed`) must never describe something that
rolled back, and must not be lost if the process dies right after commit. Events are
written to `OutboxEvent` in the same transaction as the state change; one API instance
at a time (a Postgres advisory lock) relays them to Redis pub/sub in commit order.
Cost: an extra row per transition and up to 200 ms of relay lag when idle
(ADR 0003).

**How does distributed scheduling work without double firing?**
Cron and one-time schedules are BullMQ job schedulers. Any number of scheduler
processes can run: BullMQ keeps one scheduler per id and hands each tick to one
consumer. As a second guard, the job a tick creates uses the idempotency key
`schedule:<id>:<tick>`, so even a duplicated tick creates one job. Maintenance tasks
(worker sweep, reconcile, retention) use the same mechanism, and broker repair takes a
Redis lock (ADR 0006).

**How do you scale it horizontally?**
Workers: add processes; BullMQ distributes jobs, and queue concurrency is enforced
globally in Redis, so ten workers don't multiply a queue's limit. API: stateless apart
from the refresh-token cookie, so it scales behind a load balancer; Socket.IO events
come through Redis pub/sub, so any instance can serve any browser. Scheduler: any
number, as above. The limit is Postgres write throughput (about 20 statements per job
over its life), then the dashboard aggregates. On one 4-vCPU VM with everything on it,
the API sustained 120-140 jobs/s submitted and completed and the workers drained a
backlog at 290-345 jobs/s; the box, not the workers, was the limit
([benchmark](benchmarks/2026-12-10-single-vm.md)).

**What does "at-least-once" mean for someone writing a handler?**
A handler can run more than once for the same job: a worker can crash after doing the
work but before recording it, or a lock can expire under a long GC pause. Handlers must
be idempotent, keyed on the job id (the example email handler uses it as the
Message-ID). JobFlow never claims exactly-once; it prevents duplicates it controls
(submission, schedule ticks, outcome writes) and documents the one it can't (ADR 0004).

## Design decisions and the trade-off behind each

| Decision                                                  | Why                                                                   | What it costs                                                            |
| --------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Postgres as source of truth, Redis as transport           | Durable history, SQL for the dashboard, Redis loss is survivable      | Every job costs about 20 Postgres statements; Postgres is the ceiling    |
| Commit first, enqueue second                              | A job is never in Redis without a row; a crash in between is repaired | Up to 30 s delay for a job whose enqueue failed                          |
| At-least-once delivery                                    | Exactly-once across a network needs the handler's cooperation         | Handlers must be idempotent                                              |
| Claim plus fenced outcome writes                          | BullMQ locks expire; a frozen worker can wake up late                 | A late run's result is discarded, though its side effects happened       |
| Transactional outbox                                      | Events and state can't disagree                                       | Extra write per transition; one relay at a time                          |
| Row-level security under app scoping                      | A forgotten filter fails closed instead of leaking                    | A short transaction around each query on the request path                |
| Trace context in the job payload                          | One trace from request to handler, across retries                     | A few bytes per job; re-enqueues by the scheduler join its trace instead |
| Opaque refresh token in an httpOnly cookie, JWT in memory | XSS can't steal a long-lived credential; reuse is detectable          | Two tabs refreshing at once log out                                      |
| Membership read on every user request                     | Role changes apply immediately                                        | One indexed query per dashboard request                                  |
| API keys bound to one application                         | A leaked key reaches one app's queues                                 | Services spanning apps need several keys                                 |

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
Two layers. Every query goes through `tenantScope(principal)`, which returns the
organization and, for API keys, the application; records from another tenant are 404,
not 403, so ids can't be probed. Under that, Postgres row-level security: each signed-in
request runs its queries as a restricted role with the organization set for the
transaction, so a query that forgot the scope gets no rows (ADR 0010). Tested across 12
routes plus list endpoints, and the RLS tests run deliberately unscoped queries. Sockets
join only their organization's room, and removing a member closes their sockets at once.

**"How does refresh token rotation work and what if a token is stolen?"**
Each refresh swaps the token for a new one in the same family with a conditional
update, so two concurrent uses can't both succeed. Presenting a token that was already
rotated means someone else has it: the whole family is revoked. Stored as an HMAC, so a
database leak can't mint sessions.

**"Where would this fall over first at scale?"**
Postgres writes per job, then the dashboard's aggregate queries, which scan a tenant's
history (82 to 115 ms at 500k jobs). Show the table in
[SCALABILITY_AUDIT.md](audit/SCALABILITY_AUDIT.md), then the fixes: counters table,
partitioning by month, trigram index for search, sharding the outbox relay.

**"What would you do differently?"**
Treat the broker as rebuildable from day one (it was claimed but not implemented);
fence outcome writes from the start; write the failure tests before the happy-path
ones, because every real bug the audit found was in a scenario that had no test.

## Things to say before they find them

- Delivery is at-least-once, not exactly-once. Say it first.
- Shared workers' load and hostnames are visible to every tenant.
- The dashboard's aggregate queries scan a tenant's history; fine at 500k jobs, not at
  50 million (fixes listed in the scalability audit).
- Two tabs refreshing a session at the same instant log the user out (fails safe).
- The benchmark ran on one shared VM. It shows where the bottleneck is, not production
  capacity.

## Live demo script (about 5 minutes)

1. `docker compose --profile tracing up -d`, open the dashboard, sign in as the demo user.
2. Submit a few jobs with the SDK example and watch them move through the live view.
3. Submit a job that always fails; show the attempts, the dead letter entry with its
   reason and stack, and retry it from the dead letter view.
4. Open Jaeger (http://localhost:16686) and follow that job from `POST /api/v1/jobs`
   into the worker's `handler` span.
5. Run `docker compose exec redis redis-cli FLUSHALL`, wait 15 s, show the scheduler
   log "Broker state rebuilt" and the waiting jobs completing.
6. Show `docs/FINAL_AUDIT.md` and one test that reproduces a fixed bug.

## Numbers worth remembering

- 151 automated tests: 55 unit, 53 API integration and 36 system tests against real
  Postgres and Redis, and 7 Playwright browser tests.
- Two audits: 9 bugs fixed in the first, 2 more (a lost `job.waiting` event and the
  Docker quick-start mail setting) in the second, each with a test.
- Job list stays around 1 ms at 500k jobs per tenant (keyset pagination on a covering
  index).
- Redis wipe recovered in one check interval, 15 s by default.
- One 4-vCPU VM: ~70-90 ms p50 end to end for a 10 ms handler at 120-140 jobs/s.
