/**
 * OpenTelemetry tracing setup shared by the API, worker and scheduler.
 *
 * Import this before anything else in a process entry point: the instrumentations patch
 * `http`, `ioredis` and `pino` when those modules are first loaded. That is also why it
 * lives outside the package index, which loads BullMQ and ioredis.
 *
 * Off unless an OTLP endpoint is configured, so there is no cost when nobody collects.
 */
import {
  context,
  diag,
  DiagConsoleLogger,
  DiagLogLevel,
  propagation,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from '@opentelemetry/core';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations, type Instrumentation } from '@opentelemetry/instrumentation';
import { ExpressInstrumentation, ExpressLayerType } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  SamplingDecision,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type Sampler,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { PrismaInstrumentation } from '@prisma/instrumentation';

/** Requests that only exist to be polled; tracing them is noise. */
const UNTRACED_PATHS = [
  '/api/v1/health',
  '/api/v1/ready',
  '/api/v1/metrics/prometheus',
  '/health',
  '/metrics',
];

/**
 * Starts new traces at `ratio`, except ones whose first span is a Prisma call. Those come
 * from polling loops (outbox relay, heartbeats) outside any request or job, and would
 * otherwise be a trace per poll.
 */
export function rootSampler(ratio: number): Sampler {
  const sampled = new TraceIdRatioBasedSampler(ratio);
  return {
    shouldSample: (context, traceId, spanName) =>
      spanName.startsWith('prisma:')
        ? { decision: SamplingDecision.NOT_RECORD }
        : sampled.shouldSample(context, traceId),
    toString: () => `NoPrismaRoots{${sampled.toString()}}`,
  };
}

export interface Telemetry {
  shutdown(): Promise<void>;
}

export interface TelemetryOptions {
  service: string;
  version?: string;
  env?: NodeJS.ProcessEnv;
  /** Tests pass an in-memory processor instead of the OTLP exporter. */
  spanProcessor?: SpanProcessor;
}

export function tracingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.OTEL_SDK_DISABLED === 'true') return false;
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
}

export function startTelemetry(options: TelemetryOptions): Telemetry | undefined {
  const env = options.env ?? process.env;
  if (!options.spanProcessor && !tracingEnabled(env)) return undefined;
  if (env.OTEL_LOG_LEVEL === 'debug') diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);

  // Keep the root decision with the caller's trace (parent-based), and sample new
  // traces at OTEL_TRACES_SAMPLER_ARG (default: all of them).
  const ratio = Number(env.OTEL_TRACES_SAMPLER_ARG ?? '1');
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: env.OTEL_SERVICE_NAME ?? options.service,
      ...(options.version && { [ATTR_SERVICE_VERSION]: options.version }),
    }),
    sampler: new ParentBasedSampler({ root: rootSampler(Number.isFinite(ratio) ? ratio : 1) }),
    spanProcessors: [
      options.spanProcessor ?? new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
    ],
  });

  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
    }),
  );
  trace.setGlobalTracerProvider(provider);

  registerInstrumentations({
    tracerProvider: provider,
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => UNTRACED_PATHS.includes(req.url?.split('?')[0] ?? ''),
      }),
      // Route handlers only; a span per helmet/cors/body-parser call adds nothing.
      new ExpressInstrumentation({ ignoreLayersType: [ExpressLayerType.MIDDLEWARE] }),
      new NestInstrumentation(),
      // BullMQ polls Redis constantly; only commands made inside a traced operation
      // are worth a span.
      new IORedisInstrumentation({ requireParentSpan: true }),
      new PinoInstrumentation(),
      new PrismaInstrumentation(),
    ] as Instrumentation[],
  });

  return {
    shutdown: async () => {
      await provider.shutdown();
    },
  };
}
