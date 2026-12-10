# 0002: Postgres is the source of truth, BullMQ moves jobs

## Context

BullMQ is a good dispatcher: priorities, delays, rate limits, global concurrency,
stalled-job detection, all atomic in Redis. But Redis is memory-first, its data is
awkward to query, and we need durable history, filtering, tenant scoping and audit.

## Decision

Every job is a row in Postgres. Redis only carries `{ organizationId, queueId }` under
a BullMQ job whose id equals the row id. Workers load the payload from Postgres when
they claim a job and write every state change back.

## Consequences

- The dashboard and API query Postgres for everything; Redis can be flushed and the
  reconciler rebuilds the queues from rows that should be waiting.
- Two writes per transition (Redis and Postgres) and the usual question of what
  happens between them. The processor treats Postgres as authoritative and makes
  claims conditional on the row's status.
- Payload size is bounded by `JOBFLOW_MAX_PAYLOAD_BYTES`, not by Redis memory.
- Redis must run with `maxmemory-policy noeviction`.
