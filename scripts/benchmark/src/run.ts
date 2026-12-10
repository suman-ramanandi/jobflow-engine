import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { JobFlowClient, type Job } from '@jobflow/sdk';

const { values: args } = parseArgs({
  options: {
    jobs: { type: 'string', default: '1000' },
    producers: { type: 'string', default: '20' },
    'work-ms': { type: 'string', default: '10' },
    'fail-rate': { type: 'string', default: '0' },
    concurrency: { type: 'string', default: '50' },
    application: { type: 'string', default: process.env.JOBFLOW_APPLICATION_ID },
    'timeout-s': { type: 'string', default: '600' },
    out: { type: 'string', default: join(__dirname, '..', 'results') },
  },
});

const total = Number(args.jobs);
const producers = Number(args.producers);
const workMs = Number(args['work-ms']);
const failRate = Number(args['fail-rate']);
const concurrency = Number(args.concurrency);
const applicationId = args.application;

async function main() {
  if (!applicationId) throw new Error('Pass --application <id> or set JOBFLOW_APPLICATION_ID');
  const client = new JobFlowClient();
  const runId = new Date().toISOString().replace(/[:.]/g, '-').toLowerCase();

  // A fresh queue per run keeps the numbers clean and lets us count jobs by queue.
  const queue = await client.queues.ensure(applicationId, `bench-${runId}`, {
    concurrency,
    defaultMaxAttempts: 1,
    completedRetentionDays: 1,
    failedRetentionDays: 1,
  });
  console.log(`queue ${queue.name} (${queue.id}), concurrency ${concurrency}`);
  await waitForWorkers(client, queue.id);

  console.log(`submitting ${total} jobs from ${producers} producers, ${workMs} ms of work each`);
  const submitLatencies: number[] = [];
  let next = 0;
  const submitStart = Date.now();
  await Promise.all(
    Array.from({ length: producers }, async () => {
      while (next < total) {
        const i = next++;
        const started = performance.now();
        await client.jobs.create({
          queueId: queue.id,
          name: 'bench.work',
          payload: { workMs, fail: Math.random() < failRate, i },
        });
        submitLatencies.push(performance.now() - started);
      }
    }),
  );
  const submitSeconds = (Date.now() - submitStart) / 1000;
  console.log(`submitted in ${submitSeconds.toFixed(1)} s, waiting for workers to finish`);

  await waitForDrain(client, queue.id, Number(args['timeout-s']) * 1000);

  const jobs: Job[] = [];
  for await (const job of client.jobs.iterate({ queueId: queue.id, limit: 200 })) jobs.push(job);
  const report = summarize(jobs, submitLatencies, submitSeconds);
  print(report);

  await mkdir(args.out!, { recursive: true });
  const file = join(args.out!, `${runId}.json`);
  await writeFile(file, JSON.stringify({ runId, queueId: queue.id, ...report }, null, 2));
  console.log(`\nraw numbers written to ${file}`);
}

async function waitForWorkers(client: JobFlowClient, queueId: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const queue = (await client.queues.get(queueId)) as { stats?: { workersOnline?: number } };
    if ((queue.stats?.workersOnline ?? 0) > 0) return;
    await sleep(1000);
  }
  throw new Error(
    'No worker picked up the benchmark queue within 60 s. Start workers with ' +
      'JOBFLOW_HANDLER_MODULES pointing at scripts/benchmark/dist/handler.js.',
  );
}

async function waitForDrain(client: JobFlowClient, queueId: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const queue = (await client.queues.get(queueId)) as {
      stats?: { counts?: Record<string, number> };
    };
    const c = queue.stats?.counts ?? {};
    const done = (c.COMPLETED ?? 0) + (c.FAILED ?? 0) + (c.CANCELLED ?? 0);
    process.stdout.write(`\r  ${done}/${total} finished`);
    if (done >= total) {
      process.stdout.write('\n');
      return;
    }
    await sleep(1000);
  }
  throw new Error(`Timed out waiting for ${total} jobs to finish`);
}

function summarize(jobs: Job[], submitLatencies: number[], submitSeconds: number) {
  const finished = jobs.filter((j) => j.completedAt || j.failedAt);
  const completed = jobs.filter((j) => j.status === 'COMPLETED');
  const failed = jobs.filter((j) => j.status === 'FAILED');
  const created = Math.min(...jobs.map((j) => Date.parse(j.createdAt)));
  const lastDone = Math.max(...finished.map((j) => Date.parse((j.completedAt ?? j.failedAt)!)));
  const windowMs = lastDone - created;

  const endToEnd = finished.map(
    (j) => Date.parse((j.completedAt ?? j.failedAt)!) - Date.parse(j.createdAt),
  );
  const wait = finished
    .filter((j) => j.startedAt)
    .map((j) => Date.parse(j.startedAt!) - Date.parse(j.createdAt));
  const execution = finished.map((j) => j.durationMs ?? 0);
  const busyMs = execution.reduce((a, b) => a + b, 0);

  return {
    config: { jobs: total, producers, workMs, failRate, concurrency },
    jobsSeen: jobs.length,
    completed: completed.length,
    failed: failed.length,
    failurePercent: (failed.length / Math.max(1, finished.length)) * 100,
    submitRatePerSecond: total / submitSeconds,
    throughputPerSecond: finished.length / (windowMs / 1000),
    wallClockSeconds: windowMs / 1000,
    latencyMs: {
      submit: stats(submitLatencies),
      queueWait: stats(wait),
      execution: stats(execution),
      endToEnd: stats(endToEnd),
    },
    // Share of the queue's concurrency slots spent running handlers over the run.
    slotUtilizationPercent: (busyMs / (windowMs * concurrency)) * 100,
  };
}

function stats(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
  return {
    avg: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    p50: round(at(50)),
    p95: round(at(95)),
    p99: round(at(99)),
    max: round(sorted[sorted.length - 1]),
  };
}

function print(r: ReturnType<typeof summarize>) {
  console.log('\nresults');
  console.log(
    `  finished          ${r.completed} completed, ${r.failed} failed (${r.failurePercent.toFixed(2)}%)`,
  );
  console.log(`  submit rate       ${r.submitRatePerSecond.toFixed(1)} jobs/s`);
  console.log(
    `  throughput        ${r.throughputPerSecond.toFixed(1)} jobs/s over ${r.wallClockSeconds.toFixed(1)} s`,
  );
  console.log(`  slot utilization  ${r.slotUtilizationPercent.toFixed(1)}%`);
  console.log('  latency (ms)        avg      p50      p95      p99      max');
  for (const [name, s] of Object.entries(r.latencyMs)) {
    if (!s) continue;
    const cols = [s.avg, s.p50, s.p95, s.p99, s.max].map((v) => String(v).padStart(8)).join(' ');
    console.log(`  ${name.padEnd(16)} ${cols}`);
  }
}

const round = (n: number) => Math.round(n * 10) / 10;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
