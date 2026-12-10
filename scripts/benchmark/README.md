# Benchmark

Measures JobFlow end to end: producers submit jobs over the REST API, real workers
run them, and the numbers come from the job rows Postgres recorded (created, started,
finished, duration). Nothing is simulated, so results depend entirely on the machine
and setup you run it on. One recorded run, with the hardware it ran on, is in
[docs/benchmarks](../../docs/benchmarks/2026-12-10-single-vm.md).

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
| `--metrics`     | none    | `name=url,...` Prometheus endpoints to sample |
| `--backlog`     | off     | Pause the queue while submitting, then drain  |

`--metrics` reads `process_cpu_seconds_total` and `process_resident_memory_bytes` once a
second from each endpoint (the API's `/api/v1/metrics/prometheus`, a worker's `/metrics`
on `WORKER_HTTP_PORT`) and reports average cores used and peak memory per service.

`--backlog` measures the workers on their own: it pauses the queue, submits everything,
resumes it and times the drain. Pausing needs a signed-in developer or admin, so set
`JOBFLOW_ACCESS_TOKEN` to an access token (the `accessToken` that
`POST /api/v1/auth/login` returns; it lasts 15 minutes).

Each run creates its own `bench-<timestamp>` queue, so delete old ones from the
dashboard when you are done.

## What it reports

- throughput: finished jobs divided by the time from the first submit to the last finish
- latency: submit (HTTP round trip), queue wait (created to started), execution
  (handler duration) and end to end (created to finished), as avg/p50/p95/p99/max
- failure percentage
- slot utilization: handler time divided by (wall clock x queue concurrency)
- peak backlog: the most jobs waiting in the queue at any one-second sample
- with `--metrics`: CPU (average cores) and peak RSS per service

Sample output (from the recorded run linked above):

```
results
  finished          5000 completed, 0 failed (0.00%)
  submit rate       127.7 jobs/s
  throughput        127.9 jobs/s over 39.1 s
  slot utilization  1.4%
  peak backlog      9 jobs waiting
  api               1.2 cores avg, 352.8 MB peak RSS
  worker1           0.5 cores avg, 133.1 MB peak RSS
  worker2           0.5 cores avg, 133.5 MB peak RSS
  latency (ms)        avg      p50      p95      p99      max
  submit              390.6    380.9    487.5    551.7    827.8
  queueWait            41.3       36       79       98      132
  execution            10.8       10       13       17       34
  endToEnd             72.9       70      107      126      167
```

Raw results are written to `scripts/benchmark/results/<run>.json`.
