# 0006: Schedules on BullMQ job schedulers plus idempotency keys

## Context

Cron schedules must fire once per tick even with several scheduler instances, keep
firing when one dies, and respect time zones.

## Decision

Each schedule is a BullMQ job scheduler (`upsertJobScheduler`) on an internal
`schedules` queue, with the cron pattern and IANA time zone. BullMQ guarantees one
job per tick in Redis; the scheduler process that receives it submits the real job
with idempotency key `schedule:<scheduleId>:<tickId>`, so a tick processed twice
still creates one job. One-time schedules are a single delayed job. A sync task
reconciles Redis with the `Schedule` table every minute.

## Consequences

- No leader election to build or debug; running two schedulers is just availability.
- Missed ticks while every scheduler is down are not backfilled; the next tick fires
  normally.
- Paused schedules are removed from Redis, so pausing is immediate.
