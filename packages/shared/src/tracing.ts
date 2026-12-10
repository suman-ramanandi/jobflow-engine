import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
} from '@opentelemetry/api';

// A proxy until a provider is registered (see telemetry.ts); a no-op if none ever is.
const tracer = trace.getTracer('jobflow');

/** The W3C trace context of the current span, to be carried along with a job. */
export function traceCarrier(): Record<string, string> | undefined {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return Object.keys(carrier).length ? carrier : undefined;
}

export function contextFromCarrier(carrier: Record<string, string> | undefined): Context {
  return carrier ? propagation.extract(ROOT_CONTEXT, carrier) : ROOT_CONTEXT;
}

export interface SpanOptions {
  kind?: SpanKind;
  attributes?: Attributes;
  /** Start from this context instead of the active one (e.g. a job's producer). */
  parent?: Context;
  /** Errors of this type end the span without marking it failed. */
  expected?: (err: unknown) => boolean;
}

/** Runs `fn` in a new active span and records how it ended. */
export function inSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  options: SpanOptions = {},
): Promise<T> {
  return tracer.startActiveSpan(
    name,
    { kind: options.kind ?? SpanKind.INTERNAL, attributes: options.attributes },
    options.parent ?? context.active(),
    async (span) => {
      try {
        return await fn(span);
      } catch (err) {
        if (!options.expected?.(err)) {
          span.recordException(err as Error);
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          });
        }
        throw err;
      } finally {
        span.end();
      }
    },
  );
}

export { SpanKind };

/** Exports buffered spans; call it before a process exits. A no-op when tracing is off. */
export async function flushTraces(): Promise<void> {
  const proxy = trace.getTracerProvider() as { getDelegate?: () => unknown };
  const provider = (proxy.getDelegate?.() ?? proxy) as { forceFlush?: () => Promise<void> };
  await provider.forceFlush?.().catch(() => undefined);
}

/** Adds attributes to whatever span is active (an HTTP request, a tick). */
export function annotateSpan(attributes: Attributes): void {
  trace.getActiveSpan()?.setAttributes(attributes);
}
