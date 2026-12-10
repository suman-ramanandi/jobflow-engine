# 0004: At-least-once delivery

## Context

Exactly-once execution of arbitrary handlers is not possible across a network: a
worker can finish the work and die before saying so. The choice is between maybe
losing jobs and maybe running them twice.

## Decision

At least once. A job whose worker disappears is detected through BullMQ's lock and
stalled checks and run again (up to `WORKER_MAX_STALLED_COUNT` times). Submission is
made safe to retry with idempotency keys.

## Consequences

- Handlers must be idempotent. The job id is stable across attempts and is the natural
  dedupe key (the email example uses it as the Message-ID).
- Duplicate submissions are prevented, duplicate executions are made rare: claiming is
  a conditional update, so two workers can't both record a job as running.
- The docs and SDK say this plainly rather than implying stronger guarantees.
