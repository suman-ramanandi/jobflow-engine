import { createPrismaClient } from '@jobflow/db';
import { BullQueueRegistry, createRedis, inSpan, SpanKind, submitJob } from '@jobflow/shared';
import { startTelemetry, type Telemetry } from '@jobflow/shared/dist/telemetry';
import type { JobFlowWorker } from '@jobflow/worker';
import { SpanStatusCode } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { createTenant, eventually, startApi, startWorker, type RunningApi } from './harness';

describe('tracing', () => {
  const exporter = new InMemorySpanExporter();
  let telemetry: Telemetry;
  let api: RunningApi;
  const prisma = createPrismaClient();
  const redis = createRedis(process.env.REDIS_URL!);
  const registry = new BullQueueRegistry(redis);
  let worker: JobFlowWorker;
  let queueId: string;

  beforeAll(async () => {
    telemetry = startTelemetry({
      service: 'jobflow-test',
      spanProcessor: new SimpleSpanProcessor({ exporter }),
    })!;
    api = await startApi();
    const tenant = await createTenant(api.http, { concurrency: 5 });
    queueId = tenant.queueId;
    worker = await startWorker(
      {
        greet: async ({ name }: { name: string }) => `hello ${name}`,
        explode: async () => {
          throw new Error('kaboom');
        },
      },
      { WORKER_QUEUES: queueId },
    );
  });

  afterAll(async () => {
    await worker.stop();
    await api.close();
    await registry.close();
    redis.disconnect();
    await prisma.$disconnect();
    await telemetry.shutdown();
  });

  async function submitFromRequest(name: string, maxAttempts = 1) {
    const queue = await prisma.queue.findUniqueOrThrow({ where: { id: queueId } });
    return inSpan(
      'POST /jobs',
      async (span) => {
        const { job } = await submitJob(prisma, registry, {
          queue,
          name,
          payload: { name: 'trace' },
          options: { attempts: maxAttempts },
        });
        return { job, request: span.spanContext() };
      },
      { kind: SpanKind.SERVER },
    );
  }

  const spansNamed = (name: string, traceId: string) =>
    exporter
      .getFinishedSpans()
      .filter((s) => s.name === name && s.spanContext().traceId === traceId);

  it("continues the submitter's trace in the worker", async () => {
    const { job, request } = await submitFromRequest('greet');

    const [processSpan] = await eventually(
      async () => spansNamed('process greet', request.traceId),
      (spans) => spans.length === 1,
    );
    expect(processSpan.kind).toBe(SpanKind.CONSUMER);
    expect(processSpan.parentSpanContext?.spanId).toBe(request.spanId);
    expect(processSpan.attributes['jobflow.job.id']).toBe(job.id);
    expect(processSpan.status.code).not.toBe(SpanStatusCode.ERROR);

    const [handlerSpan] = spansNamed('handler greet', request.traceId);
    expect(handlerSpan.parentSpanContext?.spanId).toBe(processSpan.spanContext().spanId);
  });

  it('marks the spans of a failing handler as errors', async () => {
    const { job, request } = await submitFromRequest('explode');
    await eventually(
      () => prisma.job.findUniqueOrThrow({ where: { id: job.id } }),
      (row) => row.status === 'FAILED',
    );

    const [processSpan] = await eventually(
      async () => spansNamed('process explode', request.traceId),
      (spans) => spans.length === 1,
    );
    const [handlerSpan] = spansNamed('handler explode', request.traceId);
    expect(handlerSpan.status).toMatchObject({ code: SpanStatusCode.ERROR, message: 'kaboom' });
    expect(handlerSpan.events.map((e) => e.name)).toContain('exception');
    expect(processSpan.status.code).toBe(SpanStatusCode.ERROR);
  });
});
