# System design

This is the design review version of JobFlow: what it is for, how the pieces fit, where
it breaks and what was deliberately left out. The mechanics (state machines, sequence
diagrams, data model) are in [architecture](architecture/README.md); the reasoning
behind individual choices is in the [ADRs](adr).

## Problem

Product teams need to run work outside the request path: emails, image processing,
reports, webhooks, nightly jobs. They need it to survive crashes and deploys, to retry
sensibly, to be visible when it goes wrong, and, for a shared platform, to keep tenants
apart.

**Goals**

- No job silently lost: anything accepted is eventually completed, failed visibly or
  dead-lettered with a reason.
- Full history per job: every attempt, error and state change.
- Multi-tenant: organizations, roles, applications with their own API keys.
- Horizontal workers; several API and scheduler instances without coordination code.
- Operable: metrics, logs with request ids, traces, a dashboard, recovery from Redis loss.

**Non-goals**

- Exactly-once execution. Not achievable without the handler's cooperation; JobFlow is
  at-least-once and says so (ADR 0004).
- Workflow orchestration (DAGs, fan-in). Jobs are independent.
- Sub-millisecond scheduling or millions of jobs a second. Postgres records every
  transition, which caps throughput well below a pure Redis queue.

## Shape

```mermaid
flowchart LR
  client[Services<br/>SDK / REST] -->|API key| api
  browser[Dashboard] -->|JWT + Socket.IO| api
  api[API<br/>NestJS, stateless] --> pg[(Postgres<br/>source of truth)]
  api --> redis[(Redis<br/>BullMQ + pub/sub)]
  sched[Scheduler<br/>any number] --> pg
  sched --> redis
  workers[Workers<br/>any number] --> redis
  workers --> pg
  api & workers & sched -. OTLP .-> otel[Collector] -.-> jaeger[Jaeger / any backend]
```

One codebase, three server processes (ADR 0001). Not microservices: they share the
schema and a `shared` package, and are separate only because they scale differently.

## The life of a job

1. **Submit.** The API validates the payload and, in one transaction, writes the job
   row, its `job.created` and `job.waiting` events and their outbox rows (plus an
   idempotency record if a key was sent). After commit it adds the job to BullMQ with
   the same id and the caller's trace context.
2. **Claim.** A worker gets it from BullMQ and claims it in Postgres with a conditional
   update that stamps `workerId` and `startedAt`, creating an execution row.
3. **Run.** The handler gets the payload, an `AbortSignal` (timeout, cancel) and a
   logger. Heartbeats keep the BullMQ lock and the worker row fresh.
4. **Record.** Success or failure is written only if the claim still matches (fencing),
   so a worker that lost its lock can't overwrite a newer attempt. Failure schedules a
   retry with backoff or dead-letters the job.
5. **Publish.** The outbox relay sends the events to Redis pub/sub; the API fans them
   out to the organization's sockets.

## Consistency

| Concern             | Mechanism                                                 | Guarantee                                                               |
| ------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| Job vs broker       | Commit, then enqueue; reconciler every 30 s               | No job in Redis without a row; a row without a Redis job is re-enqueued |
| Duplicate submits   | Idempotency key, unique per application, same transaction | One job per key for 24 h; different body with the same key is a 409     |
| Duplicate execution | BullMQ lock + Postgres claim + fenced outcome             | Rare, possible after a crash or lock loss; handlers must be idempotent  |
| Events vs state     | Transactional outbox, single relay (advisory lock)        | Events only for committed changes, in commit order                      |
| Schedule ticks      | BullMQ job schedulers + `schedule:<id>:<tick>` key        | One job per tick even with several schedulers                           |

## Failure modes

| Failure                               | What happens                                                                           | Covered by                        |
| ------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------- |
| Worker killed mid-job                 | Lock expires, job marked `STALLED`, runs again elsewhere; attempt not double counted   | system test (SIGKILL)             |
| Worker frozen, wakes up late          | Its outcome write doesn't match the claim and is dropped                               | system tests                      |
| Crash between commit and enqueue      | Reconciler enqueues it                                                                 | system test                       |
| Redis flushed                         | Scheduler detects the missing marker, rebuilds queues, schedules and unfinished jobs   | system test                       |
| Redis connections dropped             | Clients reconnect; work resumes                                                        | system test                       |
| Postgres down at claim                | Job delayed back without spending an attempt                                           | code path only, no dedicated test |
| Postgres down at completion           | Outcome retried for up to 2 min, then rerun or dead-lettered as `outcome_not_recorded` | system tests                      |
| Two schedulers                        | Each tick creates one job                                                              | system test                       |
| Removed member with an open dashboard | Their sockets are closed immediately                                                   | system test                       |

## Tenant isolation

Application code scopes every query to the principal's organization (and application,
for API keys); foreign ids are 404. Under that, Postgres row-level security limits each
signed-in request to its organization's rows, failing closed if the context is missing
(ADR 0010). Workers and the scheduler run as the owner role because they work across
tenants by design. Shared workers (no organization) are visible to every tenant, but
only as anonymous capacity: no hostname, pid or other tenants' load.

## Scale and limits

- **Measured** on one 4-vCPU VM with everything co-located: 120-140 jobs/s submitted and
  completed, ~70-90 ms p50 end to end for a 10 ms handler, backlog drain 290-345 jobs/s.
  The API process and the shared CPU were the limits
  ([benchmark](benchmarks/2026-12-10-single-vm.md)).
- **First bottleneck in production:** Postgres writes, about 20 statements over a job's
  life. Then the overview's status counts, which still read every job of a tenant (about
  50 ms at 500k jobs); a 5 s shared cache keeps that to one query per organization.
- **Next steps if it had to grow:** a counters table for the status counts, monthly
  partitions for jobs and events, more API instances for
  submission, and sharding the outbox relay by organization. See the
  [scalability audit](audit/SCALABILITY_AUDIT.md).

## Observability

- Prometheus metrics from the API and workers (queue depth, throughput, latency
  histograms, process CPU/memory).
- Structured logs (pino) with request ids; trace ids when tracing is on.
- OpenTelemetry traces across API, worker and scheduler, with the trace context carried
  in the job ([tracing](operations/tracing.md)).
- Audit log for security-relevant changes.

## What isn't built

- Job dependencies, batches, workflows.
- Per-tenant quotas beyond per-key rate limits and per-queue concurrency.
- SSO, SCIM, or fine-grained permissions beyond four roles.
- A managed-cloud deployment: the reference deployment is Docker Compose on one host
  ([Ubuntu VPS guide](deployment/ubuntu-vps.md)).
