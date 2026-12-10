import { randomUUID } from 'node:crypto';
import { JobFlowError } from './errors';
import { HttpClient } from './http';
import type {
  CreateJobInput,
  CreateScheduleInput,
  Job,
  JobDetails,
  JobMap,
  JobOptions,
  ListJobsQuery,
  Page,
  Queue,
  QueueConfig,
  Schedule,
} from './types';

export interface JobFlowClientOptions {
  baseUrl?: string;
  /** Application API key (jf_...). Preferred for services. */
  apiKey?: string;
  /** A user access token, e.g. for scripts run by a person. */
  accessToken?: string;
  timeoutMs?: number;
  /** Retries for network errors, 429 and 5xx. Default 3. */
  maxRetries?: number;
  fetch?: typeof fetch;
}

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);

/**
 * Client for the JobFlow REST API.
 *
 * Pass a job map to get typed payloads:
 *
 *   type Jobs = { 'send-email': { to: string } };
 *   const client = new JobFlowClient<Jobs>({ ... });
 *   await client.jobs.create({ queue: 'email', name: 'send-email', payload: { to: 'a@b.c' } });
 */
export class JobFlowClient<TJobs extends JobMap = JobMap> {
  readonly jobs: JobsApi<TJobs>;
  readonly queues: QueuesApi;
  readonly schedules: SchedulesApi;
  readonly deadLetter: DeadLetterApi;

  constructor(options: JobFlowClientOptions = {}) {
    const baseUrl = options.baseUrl ?? process.env.JOBFLOW_URL;
    if (!baseUrl) throw new Error('JobFlowClient needs a baseUrl (or JOBFLOW_URL)');
    const apiKey =
      options.apiKey ?? (options.accessToken ? undefined : process.env.JOBFLOW_API_KEY);

    const http = new HttpClient({
      baseUrl,
      apiKey,
      accessToken: options.accessToken,
      timeoutMs: options.timeoutMs ?? 10_000,
      maxRetries: options.maxRetries ?? 3,
      fetch: options.fetch ?? globalThis.fetch,
    });
    this.jobs = new JobsApi<TJobs>(http);
    this.queues = new QueuesApi(http);
    this.schedules = new SchedulesApi(http);
    this.deadLetter = new DeadLetterApi(http);
  }
}

class JobsApi<TJobs extends JobMap> {
  constructor(private readonly http: HttpClient) {}

  create<N extends keyof TJobs & string>(
    input: CreateJobInput<N, TJobs[N]>,
  ): Promise<Job<TJobs[N]>> {
    const idempotencyKey = input.idempotencyKey ?? randomUUID();
    return this.http.request('POST', '/jobs', {
      body: {
        queue: input.queue,
        queueId: input.queueId,
        applicationId: input.applicationId,
        name: input.name,
        payload: input.payload,
        options: normalizeOptions(input.options),
        idempotencyKey,
      },
      // With an idempotency key a resend can't create a duplicate.
      retry: true,
    });
  }

  get<N extends keyof TJobs & string = keyof TJobs & string>(
    id: string,
  ): Promise<JobDetails<TJobs[N]>> {
    return this.http.request('GET', `/jobs/${encodeURIComponent(id)}`, { retry: true });
  }

  list(query: ListJobsQuery = {}): Promise<Page<Job>> {
    return this.http.page<Job>('/jobs', {
      ...query,
      status: query.status && ([] as string[]).concat(query.status),
    });
  }

  /** Iterate every job matching the query, page by page. */
  async *iterate(query: Omit<ListJobsQuery, 'cursor'> = {}): AsyncGenerator<Job> {
    let cursor: string | undefined;
    do {
      const page = await this.list({ ...query, cursor });
      yield* page.data;
      cursor = page.meta.nextCursor ?? undefined;
    } while (cursor);
  }

  cancel(id: string): Promise<Job> {
    return this.http.request('POST', `/jobs/${encodeURIComponent(id)}/cancel`);
  }

  retry(id: string): Promise<Job> {
    return this.http.request('POST', `/jobs/${encodeURIComponent(id)}/retry`);
  }

  replay(id: string): Promise<Job> {
    return this.http.request('POST', `/jobs/${encodeURIComponent(id)}/replay`);
  }

  remove(id: string): Promise<void> {
    return this.http.request('DELETE', `/jobs/${encodeURIComponent(id)}`);
  }

  retryFailed(
    input: { queueId?: string; limit?: number } = {},
  ): Promise<{ retried: number; requested: number }> {
    return this.http.request('POST', '/jobs/retry-failed', { body: input });
  }

  /** Poll until the job reaches COMPLETED, FAILED or CANCELLED. */
  async waitFor(
    id: string,
    opts: { timeoutMs?: number; intervalMs?: number } = {},
  ): Promise<JobDetails> {
    const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
    const interval = opts.intervalMs ?? 500;
    for (;;) {
      const job = await this.get(id);
      if (TERMINAL.has(job.status)) return job as JobDetails;
      if (Date.now() + interval > deadline) {
        throw new JobFlowError(
          `Timed out waiting for job ${id} (last status ${job.status})`,
          0,
          'wait_timeout',
        );
      }
      await new Promise((r) => setTimeout(r, interval));
    }
  }
}

class QueuesApi {
  constructor(private readonly http: HttpClient) {}

  list(applicationId?: string): Promise<Queue[]> {
    return this.http.request('GET', '/queues', { query: { applicationId }, retry: true });
  }

  get(id: string): Promise<Queue> {
    return this.http.request('GET', `/queues/${encodeURIComponent(id)}`, { retry: true });
  }

  create(input: QueueConfig & { applicationId: string; name: string }): Promise<Queue> {
    return this.http.request('POST', '/queues', { body: input });
  }

  update(id: string, config: QueueConfig): Promise<Queue> {
    return this.http.request('PATCH', `/queues/${encodeURIComponent(id)}`, { body: config });
  }

  /**
   * Create the queue if it doesn't exist, otherwise bring its config in line.
   * Handy at service start-up.
   */
  async ensure(applicationId: string, name: string, config: QueueConfig = {}): Promise<Queue> {
    const existing = (await this.list(applicationId)).find((q) => q.name === name);
    if (!existing) {
      try {
        return await this.create({ ...config, applicationId, name });
      } catch (err) {
        // Another instance created it first.
        if (!(err instanceof JobFlowError && err.status === 409)) throw err;
        const raced = (await this.list(applicationId)).find((q) => q.name === name);
        if (!raced) throw err;
        return Object.keys(config).length ? this.update(raced.id, config) : raced;
      }
    }
    return Object.keys(config).length ? this.update(existing.id, config) : existing;
  }

  pause(id: string): Promise<Queue> {
    return this.http.request('POST', `/queues/${encodeURIComponent(id)}/pause`);
  }

  resume(id: string): Promise<Queue> {
    return this.http.request('POST', `/queues/${encodeURIComponent(id)}/resume`);
  }
}

class SchedulesApi {
  constructor(private readonly http: HttpClient) {}

  list(queueId?: string): Promise<Schedule[]> {
    return this.http.request('GET', '/schedules', { query: { queueId }, retry: true });
  }

  create(input: CreateScheduleInput): Promise<Schedule> {
    return this.http.request('POST', '/schedules', { body: serializeDates(input) });
  }

  update(id: string, input: Partial<Omit<CreateScheduleInput, 'queueId'>>): Promise<Schedule> {
    return this.http.request('PATCH', `/schedules/${encodeURIComponent(id)}`, {
      body: serializeDates(input),
    });
  }

  pause(id: string): Promise<Schedule> {
    return this.http.request('POST', `/schedules/${encodeURIComponent(id)}/pause`);
  }

  resume(id: string): Promise<Schedule> {
    return this.http.request('POST', `/schedules/${encodeURIComponent(id)}/resume`);
  }

  remove(id: string): Promise<void> {
    return this.http.request('DELETE', `/schedules/${encodeURIComponent(id)}`);
  }
}

class DeadLetterApi {
  constructor(private readonly http: HttpClient) {}

  list(
    query: {
      queueId?: string;
      reason?: string;
      search?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<Page<Job>> {
    return this.http.page<Job>('/dead-letter', query);
  }

  retry(id: string): Promise<Job> {
    return this.http.request('POST', `/dead-letter/${encodeURIComponent(id)}/retry`);
  }

  bulkRetry(input: {
    jobIds?: string[];
    queueId?: string;
    limit?: number;
  }): Promise<{ retried: number; requested: number }> {
    return this.http.request('POST', '/dead-letter/bulk-retry', { body: input });
  }
}

function normalizeOptions(options: JobOptions | undefined) {
  if (!options) return undefined;
  const { backoff, ...rest } = options;
  return serializeDates({
    ...rest,
    backoff: typeof backoff === 'string' ? { type: backoff } : backoff,
  });
}

function serializeDates<T extends object>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
