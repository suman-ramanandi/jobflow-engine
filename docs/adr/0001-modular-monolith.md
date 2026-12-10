# 0001: One codebase, three processes

## Context

A job platform has parts with very different scaling and failure profiles: an HTTP
API, processes that run arbitrary user code, and something that fires schedules.
Splitting them into separate services with their own repos and databases would buy
independence we don't need yet and cost a lot of glue.

## Decision

A pnpm monorepo with one Prisma schema and a shared package. The API, worker and
scheduler are separate processes (and containers) built from it. They share types,
the backoff function, event schemas and BullMQ wiring by import, not by copying.

## Consequences

- One migration history, one set of models; a schema change is one PR.
- The worker can crash on bad handler code without taking the API with it.
- The processes have to be deployed at compatible versions. Migrations are additive
  so an old worker keeps running against a newer schema during a rollout.
