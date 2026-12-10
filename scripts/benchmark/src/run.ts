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
    // Prometheus endpoints to sample CPU and memory from, e.g.
    // api=http://localhost:3000/api/v1/metrics/prometheus,worker=http://localhost:9464/metrics
    metrics: { type: 'string', default: '' },
    // Pause the queue while submitting, then let the workers drain the whole backlog:
    // measures the worker side on its own.
    backlog: { type: 'boolean', default: false },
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
  const sampler = startSampler(client, queue.id, parseTargets(args.metrics!));

  // Pausing is a dashboard-user action; API keys can't do it.
  const admin = args.backlog ? userClient() : undefined;
  if (admin) await admin.queues.pause(queue.id);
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
  const drainStart = Date.now();
  if (admin) await admin.queues.resume(queue.id);
  console.log(`submitted in ${submitSeconds.toFixed(1)} s, waiting for workers to finish`);

  await waitForDrain(client, queue.id, Number(args['timeout-s']) * 1000);
  const samples = await sampler.stop();

  const jobs: Job[] = [];
  for await (const job of client.jobs.iterate({ queueId: queue.id, limit: 200 })) jobs.push(job);
  const report = {
    ...summarize(jobs, submitLatencies, submitSeconds, args.backlog ? drainStart : undefined),
    ...samples,
  };
  print(report);

  await mkdir(args.out!, { recursive: true });
  const file = join(args.out!, `${runId}.json`);
  await writeFile(file, JSON.stringify({ runId, queueId: queue.id, ...report }, null, 2));
  console.log(`\nraw numbers written to ${file}`);
}

function userClient(): JobFlowClient {
  const token = process.env.JOBFLOW_ACCESS_TOKEN;
  if (!token) {
    throw new Error(
      '--backlog needs JOBFLOW_ACCESS_TOKEN: an access token for a developer or admin ' +
        '(see the README for how to get one)',
    );
  }
  return new JobFlowClient({ apiKey: token });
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

function summarize(
  jobs: Job[],
  submitLatencies: number[],
  submitSeconds: number,
  drainStart?: number,
) {
  const finished = jobs.filter((j) => j.completedAt || j.failedAt);
  const completed = jobs.filter((j) => j.status === 'COMPLETED');
  const failed = jobs.filter((j) => j.status === 'FAILED');
  // With --backlog, time starts when the queue is resumed, not at the first submit.
  const created = drainStart ?? Math.min(...jobs.map((j) => Date.parse(j.createdAt)));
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
    config: { jobs: total, producers, workMs, failRate, concurrency, backlog: !!drainStart },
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

interface Target {
  name: string;
  url: string;
}

function parseTargets(spec: string): Target[] {
  return spec
    .split(',')
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const url = pair.slice(at + 1);
      if (at < 1 || !url) throw new Error(`--metrics expects name=url pairs, got "${pair}"`);
      return { name, url };
    });
}

/**
 * Once a second: the queue's backlog (waiting + delayed jobs), and CPU time and resident
 * memory of each service from its Prometheus endpoint (prom-client default metrics).
 */
function startSampler(client: JobFlowClient, queueId: string, targets: Target[]) {
  const backlog: number[] = [];
  const cpu = new Map<string, { first: number; last: number }>();
  const rss = new Map<string, number>();
  const startedAt = Date.now();
  let running = true;

  const sampleQueue = async () => {
    const queue = (await client.queues.get(queueId)) as {
      stats?: { counts?: Record<string, number> };
    };
    const c = queue.stats?.counts ?? {};
    backlog.push((c.WAITING ?? 0) + (c.DELAYED ?? 0) + (c.RETRYING ?? 0));
  };
  const sampleTarget = async ({ name, url }: Target) => {
    const text = await (await fetch(url)).text();
    const value = (metric: string) => {
      const line = text
        .split('\n')
        .find((l) => new RegExp(`^\\w*${metric}(\\{[^}]*\\})? `).test(l));
      return line ? Number(line.split(' ').pop()) : undefined;
    };
    const seconds = value('process_cpu_seconds_total');
    if (seconds !== undefined) {
      const seen = cpu.get(name);
      cpu.set(name, { first: seen?.first ?? seconds, last: seconds });
    }
    const bytes = value('process_resident_memory_bytes');
    if (bytes !== undefined) rss.set(name, Math.max(rss.get(name) ?? 0, bytes));
  };

  const loop = (async () => {
    while (running) {
      await Promise.all([sampleQueue(), ...targets.map(sampleTarget)]).catch(() => undefined);
      await sleep(1000);
    }
  })();

  return {
    async stop() {
      running = false;
      await loop;
      const elapsed = (Date.now() - startedAt) / 1000;
      return {
        backlog: { peak: Math.max(0, ...backlog), samples: backlog },
        resources: Object.fromEntries(
          targets.map(({ name }) => {
            const c = cpu.get(name);
            return [
              name,
              {
                // Average cores busy over the run; 1.0 = one core fully used.
                cpuCores: c ? round((c.last - c.first) / elapsed) : null,
                peakRssMb: rss.has(name) ? round(rss.get(name)! / 1024 / 1024) : null,
              },
            ];
          }),
        ),
      };
    },
  };
}

type Report = ReturnType<typeof summarize> &
  Awaited<ReturnType<ReturnType<typeof startSampler>['stop']>>;

function print(r: Report) {
  console.log('\nresults');
  console.log(
    `  finished          ${r.completed} completed, ${r.failed} failed (${r.failurePercent.toFixed(2)}%)`,
  );
  console.log(`  submit rate       ${r.submitRatePerSecond.toFixed(1)} jobs/s`);
  console.log(
    `  throughput        ${r.throughputPerSecond.toFixed(1)} jobs/s over ${r.wallClockSeconds.toFixed(1)} s`,
  );
  console.log(`  slot utilization  ${r.slotUtilizationPercent.toFixed(1)}%`);
  console.log(`  peak backlog      ${r.backlog.peak} jobs waiting`);
  for (const [name, use] of Object.entries(r.resources)) {
    console.log(
      `  ${name.padEnd(17)} ${use.cpuCores ?? '?'} cores avg, ${use.peakRssMb ?? '?'} MB peak RSS`,
    );
  }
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
