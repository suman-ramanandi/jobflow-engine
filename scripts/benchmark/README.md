# Benchmark

Measures JobFlow end to end: producers submit jobs over the REST API, real workers
run them, and the numbers come from the job rows Postgres recorded (created, started,
finished, duration). Nothing is simulated, so results depend entirely on the machine
and setup you run it on. There are no published numbers in this repo on purpose.

## Running it

1. Start the stack (`docker compose up -d --build`, or the services locally).
2. Start one or more workers that can run benchmark jobs:

   ```sh
   pnpm --filter @jobflow/benchmark build
   JOBFLOW_HANDLER_MODULES=$PWD/scripts/benchmark/dist/handler.js pnpm --filter @jobflow/worker start
   ```

3. Create an application and an API key in the dashboard, then:

   ```sh
   export JOBFLOW_URL=http://localhost:3000 JOBFLOW_API_KEY=jf_... JOBFLOW_APPLICATION_ID=...
   pnpm --filter @jobflow/benchmark start -- --jobs 5000 --producers 50 --concurrency 100 --work-ms 10
   ```

The API rate limits each credential (`RATE_LIMIT_PER_MINUTE`, 600 by default). The
SDK backs off on 429s, so a large run still finishes, but the submit rate you see is
then the rate limit. Raise it on the API for benchmark runs.

| Flag            | Default | Meaning                                       |
| --------------- | ------- | --------------------------------------------- |
| `--jobs`        | 1000    | Jobs to submit                                |
| `--producers`   | 20      | Parallel submitters                           |
| `--work-ms`     | 10      | How long each handler sleeps                  |
| `--fail-rate`   | 0       | Fraction of jobs that throw a permanent error |
| `--concurrency` | 50      | Queue concurrency across all workers          |
| `--timeout-s`   | 600     | Give up waiting after this long               |

Each run creates its own `bench-<timestamp>` queue, so delete old ones from the
dashboard when you are done.

## What it reports

- throughput: finished jobs divided by the time from the first submit to the last finish
- latency: submit (HTTP round trip), queue wait (created to started), execution
  (handler duration) and end to end (created to finished), as avg/p50/p95/p99/max
- failure percentage
- slot utilization: handler time divided by (wall clock x queue concurrency)

Raw results are written to `scripts/benchmark/results/<run>.json`.
