import { JobFlowError } from './errors';

export interface HttpOptions {
  baseUrl: string;
  apiKey?: string;
  accessToken?: string;
  timeoutMs: number;
  maxRetries: number;
  fetch: typeof fetch;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | string[] | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Safe to resend after a network error or 5xx. */
  retry?: boolean;
}

interface Envelope<T> {
  data: T;
  meta?: unknown;
}

export class HttpClient {
  private readonly root: string;

  constructor(private readonly options: HttpOptions) {
    this.root = `${options.baseUrl.replace(/\/+$/, '')}/api/v1`;
  }

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    const envelope = await this.send<T>(method, path, opts);
    return envelope?.data as T;
  }

  /** Like request(), but keeps the pagination meta. */
  async page<T>(
    path: string,
    query: RequestOptions['query'],
  ): Promise<{ data: T[]; meta: { limit: number; nextCursor: string | null } }> {
    const envelope = await this.send<T[]>('GET', path, { query, retry: true });
    return envelope as { data: T[]; meta: { limit: number; nextCursor: string | null } };
  }

  private async send<T>(
    method: string,
    path: string,
    opts: RequestOptions,
  ): Promise<Envelope<T> | undefined> {
    const url = new URL(this.root + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value === undefined) continue;
      url.searchParams.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }

    const token = this.options.apiKey ?? this.options.accessToken;
    const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const attempts = opts.retry ? this.options.maxRetries + 1 : 1;
    let lastError: JobFlowError | undefined;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const res = await this.options.fetch(url, {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: AbortSignal.timeout(this.options.timeoutMs),
        });
        if (res.status === 204) return undefined;

        const text = await res.text();
        const json = text ? (JSON.parse(text) as unknown) : undefined;
        if (res.ok) return json as Envelope<T>;

        const error = (
          json as {
            error?: { code?: string; message?: string; requestId?: string; details?: unknown };
          }
        )?.error;
        lastError = new JobFlowError(
          error?.message ?? `${method} ${path} failed with ${res.status}`,
          res.status,
          error?.code ?? 'http_error',
          error?.requestId ?? res.headers.get('x-request-id') ?? undefined,
          error?.details,
        );
      } catch (err) {
        if (err instanceof JobFlowError) throw err;
        lastError = new JobFlowError(
          err instanceof Error ? err.message : String(err),
          0,
          'network_error',
        );
      }

      if (!lastError.retryable || attempt === attempts) break;
      await delay(Math.min(250 * 2 ** (attempt - 1), 4000) * (0.5 + Math.random() / 2));
    }
    throw lastError;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
