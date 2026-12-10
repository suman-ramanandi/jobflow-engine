# Tracing

The API, worker and scheduler export OpenTelemetry traces over OTLP/HTTP. Tracing is
off unless `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`) is set,
so a default install pays nothing for it.

## Trying it locally

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318 \
  docker compose --profile tracing up -d --build
```

This adds an OpenTelemetry Collector (`infrastructure/otel/collector.yaml`) and Jaeger.
Submit a job and open http://localhost:16686. You can also put the variable in `.env`.

Without Docker, point the services at any OTLP/HTTP endpoint:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 pnpm --filter @jobflow/api start
```

## What a trace looks like

A job submitted over the API produces one trace that crosses processes:

```
api     POST /api/v1/jobs
api       request handler / JobsController.create
api         prisma:client:transaction        (job row + outbox + job.created/job.waiting)
api         evalsha                          (BullMQ add)
worker      process send-email               CONSUMER, linked by the W3C context in the job data
worker        prisma:client:transaction      (claim)
worker        handler send-email             ERROR status + exception event if it throws
worker        prisma:client:transaction      (outcome)
```

The trace context travels in the BullMQ job data (`trace`), so BullMQ retries and stall
recovery show up as more `process` spans in the same trace. A retry from the API or
dashboard is a new enqueue, so it joins the trace of that request instead. Jobs that the
scheduler re-enqueues (reconcile, broker repair) join the maintenance trace that did it:
the original context lives only in Redis and isn't kept in Postgres.

Scheduler work gets its own traces: `schedule tick` (with `jobflow.schedule.id`) for each
fired schedule, whose jobs then continue that trace in the worker, `maintenance <task>`
for the sweeps, and `broker repair` when Redis lost its data.

Useful attributes: `jobflow.job.id`, `jobflow.job.name`, `jobflow.job.attempt`,
`jobflow.organization.id`, `messaging.destination.name` (the BullMQ queue) and
`jobflow.job.superseded` when a stale worker lost the claim.

## Keeping the overhead down

- Health, readiness and metrics requests are not traced.
- Redis commands get a span only inside a traced operation, so BullMQ's polling doesn't.
- Prisma queries that would start a trace on their own (outbox relay polling, worker
  heartbeats) are dropped. The same queries inside a request or job are kept.
- Express middleware layers are skipped; route handlers are kept.
- `OTEL_TRACES_SAMPLER_ARG` sets the fraction of new traces kept (default `1`). Child
  spans follow the parent's decision, so a sampled request keeps its worker spans.
- Spans are exported in batches off the hot path. The worker and scheduler flush on
  shutdown.

## Settings

| Variable                             | Default                                  | Notes                                |
| ------------------------------------ | ---------------------------------------- | ------------------------------------ |
| `OTEL_EXPORTER_OTLP_ENDPOINT`        | unset (tracing off)                      | Base URL; `/v1/traces` is appended   |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | unset                                    | Full URL, overrides the one above    |
| `OTEL_EXPORTER_OTLP_HEADERS`         | unset                                    | e.g. an API key for a hosted backend |
| `OTEL_TRACES_SAMPLER_ARG`            | `1`                                      | Ratio of new traces to keep          |
| `OTEL_SERVICE_NAME`                  | `jobflow-api` / `-worker` / `-scheduler` |                                      |
| `OTEL_SDK_DISABLED`                  | `false`                                  | `true` turns tracing off             |
| `OTEL_LOG_LEVEL`                     | unset                                    | `debug` logs exporter problems       |

The usual `OTEL_BSP_*` batch settings apply as well.

## Tests

`tests/system/tracing.int-spec.ts` runs a real worker against Postgres and Redis with an
in-memory exporter and checks that the worker's span is a child of the submitting span,
and that a failing handler marks its spans as errors.
