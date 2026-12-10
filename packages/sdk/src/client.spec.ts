import { JobFlowClient } from './client';
import { JobFlowError } from './errors';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const impl = async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift() ?? { status: 500 };
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status,
    });
  };
  return { calls, fetch: impl as typeof fetch };
}

describe('JobFlowClient', () => {
  it('submits a job with the API key and an idempotency key', async () => {
    const { calls, fetch } = fakeFetch([
      { status: 201, body: { data: { id: 'job-1', status: 'WAITING' } } },
    ]);
    const client = new JobFlowClient<{ 'send-welcome-email': { email: string } }>({
      baseUrl: 'http://jobflow.test/',
      apiKey: 'jf_key',
      fetch,
    });

    const job = await client.jobs.create({
      queue: 'email',
      name: 'send-welcome-email',
      payload: { email: 'user@example.com' },
      options: { attempts: 3, backoff: 'exponential' },
    });

    expect(job.id).toBe('job-1');
    expect(calls[0].url).toBe('http://jobflow.test/api/v1/jobs');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer jf_key');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.options).toEqual({ attempts: 3, backoff: { type: 'exponential' } });
    expect(body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('retries job submission on 5xx with the same idempotency key', async () => {
    const { calls, fetch } = fakeFetch([
      { status: 503, body: { error: { code: 'unavailable', message: 'down' } } },
      { status: 201, body: { data: { id: 'job-2' } } },
    ]);
    const client = new JobFlowClient({
      baseUrl: 'http://jobflow.test',
      apiKey: 'k',
      fetch,
      maxRetries: 2,
    });

    await client.jobs.create({ queue: 'q', name: 'n', payload: {} });

    expect(calls).toHaveLength(2);
    const keys = calls.map((c) => JSON.parse(String(c.init.body)).idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it('does not retry client errors and surfaces the API error', async () => {
    const { calls, fetch } = fakeFetch([
      {
        status: 404,
        body: { error: { code: 'not_found', message: 'Queue not found', requestId: 'req-1' } },
      },
    ]);
    const client = new JobFlowClient({ baseUrl: 'http://jobflow.test', apiKey: 'k', fetch });

    const err = await client.jobs
      .create({ queue: 'missing', name: 'n', payload: {} })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobFlowError);
    expect(err).toMatchObject({ status: 404, code: 'not_found', requestId: 'req-1' });
    expect(calls).toHaveLength(1);
  });

  it('encodes list filters as query parameters', async () => {
    const { calls, fetch } = fakeFetch([
      { status: 200, body: { data: [], meta: { limit: 10, nextCursor: null } } },
    ]);
    const client = new JobFlowClient({ baseUrl: 'http://jobflow.test', apiKey: 'k', fetch });

    await client.jobs.list({ status: ['FAILED', 'RETRYING'], limit: 10 });
    expect(calls[0].url).toBe('http://jobflow.test/api/v1/jobs?status=FAILED%2CRETRYING&limit=10');
  });

  it('requires a base URL', () => {
    const previous = process.env.JOBFLOW_URL;
    delete process.env.JOBFLOW_URL;
    expect(() => new JobFlowClient({ apiKey: 'k' })).toThrow(/baseUrl/);
    process.env.JOBFLOW_URL = previous;
  });
});
