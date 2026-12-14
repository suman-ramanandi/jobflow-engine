# Scalability audit

What limits JobFlow as load grows, with measurements where they were taken. Baseline
`b6b6571`; one index was added in `724c4d3`.

## Method

Postgres 16 in a container with default settings. One tenant seeded with 500,000 jobs
(1 in 20 failed, 1 in 7 waiting, the rest completed, spread over the last 6 days) and
500,000 executions, then `ANALYZE`. Each query below is the SQL the API sends (taken
from the services), run with `EXPLAIN ANALYZE`. Numbers are single runs on a warm
cache: they show the shape (index vs scan, how it grows), not production latency. The
benchmark in `scripts/benchmark` was not run in this audit.

## Measured queries at 500k jobs per tenant

| Query (where it's used)                                       | Plan                                   | Time   | Grows with           |
| ------------------------------------------------------------- | -------------------------------------- | ------ | -------------------- |
| Job list, first page (jobs page)                              | Index-only scan `(org, createdAt, id)` | 1 ms   | page size            |
| Name search with matches                                      | Same index, filter                     | 0.3 ms | distance to matches  |
| Name search with no match (before the trigram index, see P2)  | Parallel seq scan                      | 139 ms | tenant's job count   |
| Dead letter list                                              | Index `(org, deadLetteredAt)`          | 0.7 ms | page size            |
| Status counts (overview, `GROUP BY status`)                   | Parallel seq scan                      | 82 ms  | tenant's job count   |
| Wait-time latency (overview, `Job.startedAt` in window)       | Parallel seq scan                      | 78 ms  | tenant's job count   |
| Oldest waiting per queue (queue health)                       | Bitmap on `(status, enqueuedAt)`       | 115 ms | all waiting jobs     |
| Throughput buckets, 24 h (overview), before                   | Seq scan on `JobExecution`             | 170 ms | all executions       |
| Throughput buckets, 24 h, after `(org, finishedAt)` index     | Index range                            | 52 ms  | executions in window |
| Throughput buckets, 1 h, after index                          | Index range                            | 2 ms   | executions in window |
| Reconcile-enqueue (every 30 s)                                | Index `(status, enqueuedAt)`           | 0.1 ms | stuck jobs           |
| Sweep-abandoned (every 60 s, new)                             | Index `(status, enqueuedAt)`           | 1 ms   | active jobs          |
| Broker repair page of 500 unfinished jobs (only after a wipe) | Primary key scan, filter on status     | 9.5 ms | per page             |

## Findings

### P1. Dashboard aggregates scan the tenant's whole history (Medium)

The overview's status counts and wait-time query, and queue health's oldest-waiting
query, read every matching row. At 500k jobs they take 80 to 115 ms each and they run
together on every overview load and refresh, per user. At 10M jobs per tenant that is
seconds. Retention (7 days completed, 30 days failed by default) bounds it in practice,
which is why it was not urgent.

**Recommendation:** a `QueueStats` table updated in the same transactions that change
job status (or a counter in Redis rebuilt from Postgres), and a few seconds of
per-organization caching for the overview. For wait time, an index on
`(organizationId, startedAt)` would turn the scan into a range read.

**Partly fixed.** Re-measured on the same fresh 500k seed as P2 (after `VACUUM
ANALYZE`, warm cache, third run):

| Query                               | Before                    | After                               |
| ----------------------------------- | ------------------------- | ----------------------------------- |
| Wait time, 24 h window              | 124 ms, seq scan          | 59 ms, range on `(org, startedAt)`  |
| Oldest waiting per queue (2 queues) | 57 ms, bitmap on 68k rows | 0.1 ms, one index probe per queue   |
| Status counts (`GROUP BY status`)   | 48 ms, seq scan           | unchanged; cached                   |
| Per-queue status counts             | 53 ms, seq scan           | unchanged (queue list and overview) |

Wait time now grows with the jobs started inside the window, not with history. The
oldest-waiting query became a `LATERAL ... ORDER BY "createdAt" LIMIT 1` per queue on
the existing `(org, status, createdAt)` index. The overview result is cached for 5 s
per organization and range in each API instance, and concurrent requests share one
query, so ten open tabs and a burst of job events cost one run.

The status counts were left as a scan on purpose. A counters table has to be updated
in every transaction that changes a job's status (API, worker, scheduler, retention)
and repaired when it drifts; at this project's scale the cache is enough. It is the
next step if a tenant reaches tens of millions of retained jobs.

### P2. Name search falls back to a scan (Low)

`contains` with `mode: 'insensitive'` is `ILIKE '%term%'`. When matches are recent it
is fast because it walks the list index; when nothing matches it reads the whole
tenant. **Recommendation:** `pg_trgm` GIN index on `Job.name`, or prefix search.

**Fixed** with a `pg_trgm` GIN index on `Job.name` (migration
`20261214090000_job_name_trigram`). Re-measured on a fresh seed of the same shape
(500,000 jobs, Postgres 16.15 on a 4-vCPU cloud container, default settings, warm
cache, third run of each query, `EXPLAIN ANALYZE` of the list query with `LIMIT 51`):

| Search term                          | Without index      | With index               |
| ------------------------------------ | ------------------ | ------------------------ |
| No match (`no-such-job`)             | 106 ms, seq scan   | 6 ms, bitmap on trigram  |
| Rare match (`report-99`, 1,500 hits) | 100 ms, seq scan   | 14 ms, bitmap on trigram |
| Common match (`invoice`)             | 0.3 ms, list index | 0.3 ms, list index       |
| Two characters (`zz`)                | 87 ms, seq scan    | 96 ms, seq scan          |

Terms shorter than three characters have no trigrams to look up and still scan. The
index is not tenant-scoped, so in a shared database a term common in another tenant's
jobs costs some extra heap rechecks; `btree_gin` with `(organizationId, name)` would
fix that if it ever shows up.

### P3. Postgres writes per job (by reading)

A job's life costs about 18 to 20 statements in 4 transactions: submit (idempotency
check, job insert, idempotency insert, event and outbox), enqueue mark (update plus
event and outbox), claim (update, execution update, select, execution insert, event and
outbox), and completion (execution update, job update, event and outbox). Postgres,
not Redis, is the throughput ceiling; the outbox doubles event writes on purpose.
**Recommendation if needed:** drop the separate `enqueuedAt` transaction by marking
optimistically, batch-insert events, and partition `Job`, `JobExecution` and `JobEvent`
by month so retention becomes `DROP PARTITION` instead of batched deletes.

### P4. Outbox relay is a single drainer (by reading)

One API instance at a time drains (advisory lock), 500 rows per batch, with a short
sleep when idle. Every API instance subscribes to Redis and fans out to its own
sockets, so the WebSocket side scales horizontally; the relay itself does not. It is
fine for thousands of events per second; beyond that, shard by organization hash with
one advisory lock per shard.

### P5. Broker repair cost (by reading; introduced in this audit)

After a Redis wipe, repair asks BullMQ for the state of each unfinished job: one Redis
round trip per job, in pages of 500. With 1M queued jobs that is minutes, during which
newly submitted jobs work normally and older ones come back gradually. **Recommendation:**
pipeline `getJobState` per page (one round trip per 500) and re-enqueue with `addBulk`.

### P6. Per-request membership lookup (introduced in this audit)

The fix for stale roles adds one primary-key-like lookup per user request. User traffic
is dashboard traffic, far below job traffic, and API-key requests already did the same.
If it ever matters, cache membership for a few seconds and invalidate on change.

### P7. Workers and Redis

BullMQ gives each job to one worker; global concurrency and rate limits are enforced
in Redis across all workers, so adding workers is linear until Redis or Postgres
saturate. Each worker heartbeats every 5 s and refreshes its queue list every 10 s:
1,000 workers mean about 300 small writes per second on `Worker` rows. Workers can be
restricted to queues (`WORKER_QUEUES`) to keep hot tenants apart.

## What scales well already

- Keyset pagination everywhere lists can grow (jobs, events), never `OFFSET`.
- Payloads stay in Postgres; Redis holds ids and routing data only, so Redis memory is
  proportional to queued jobs, not their size.
- Retention deletes in batches of 2,000 so it does not hold long locks.
- API, worker and scheduler are stateless and run as multiple instances; schedulers
  dedupe through BullMQ and idempotency keys.
