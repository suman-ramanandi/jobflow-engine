import { ROOT_CONTEXT, SpanKind } from '@opentelemetry/api';
import { SamplingDecision } from '@opentelemetry/sdk-trace';
import { rootSampler, tracingEnabled } from './telemetry';

const traceId = 'd4cda95b652f4a1592b449d5929fda1b';

describe('tracingEnabled', () => {
  it('is off without an endpoint', () => {
    expect(tracingEnabled({})).toBe(false);
    expect(tracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: '' })).toBe(false);
  });

  it('is on with either endpoint variable', () => {
    expect(tracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318' })).toBe(true);
    expect(tracingEnabled({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://c:4318/v1/traces' })).toBe(
      true,
    );
  });

  it('respects OTEL_SDK_DISABLED', () => {
    expect(
      tracingEnabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://c:4318', OTEL_SDK_DISABLED: 'true' }),
    ).toBe(false);
  });
});

describe('rootSampler', () => {
  const sample = (ratio: number, name: string) =>
    rootSampler(ratio).shouldSample(ROOT_CONTEXT, traceId, name, SpanKind.INTERNAL, {}, [])
      .decision;

  it('drops traces that would start with a database call', () => {
    expect(sample(1, 'prisma:client:transaction')).toBe(SamplingDecision.NOT_RECORD);
  });

  it('samples other roots at the configured ratio', () => {
    expect(sample(1, 'POST /api/v1/jobs')).toBe(SamplingDecision.RECORD_AND_SAMPLED);
    expect(sample(0, 'POST /api/v1/jobs')).toBe(SamplingDecision.NOT_RECORD);
  });
});
