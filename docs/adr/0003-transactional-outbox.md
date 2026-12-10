# 0003: Transactional outbox for events

## Context

The dashboard shows changes live, and other instances need to hear about them.
Publishing to Redis directly after a database write either loses events (crash after
commit) or announces things that didn't happen (publish before a rollback).

## Decision

Writers insert an `OutboxEvent` in the same transaction as the change. The API runs a
relay that takes a transaction-scoped advisory lock, reads unpublished rows with
`FOR UPDATE SKIP LOCKED`, publishes them to the `jobflow:events` channel and marks
them published. Each API instance's Socket.IO gateway subscribes to that channel.

## Consequences

- Events are published if and only if the change committed, in commit order per relay
  batch.
- Live updates lag by up to the relay interval (a few hundred milliseconds).
- Delivery to browsers is at most once: a socket that is disconnected misses events
  and the dashboard refetches on reconnect. The `JobEvent` table is the durable
  history.
