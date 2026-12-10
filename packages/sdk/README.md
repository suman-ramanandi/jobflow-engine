# @jobflow/sdk

TypeScript client for the JobFlow Engine REST API. No runtime dependencies; needs Node 18+ (global `fetch`).

```ts
import { JobFlowClient } from '@jobflow/sdk';

const client = new JobFlowClient({
  baseUrl: process.env.JOBFLOW_URL,
  apiKey: process.env.JOBFLOW_API_KEY,
});

await client.jobs.create({
  queue: 'email',
  name: 'send-welcome-email',
  payload: { email: 'user@example.com' },
  options: { attempts: 3, backoff: 'exponential' },
});
```

`baseUrl` and `apiKey` fall back to `JOBFLOW_URL` and `JOBFLOW_API_KEY`.

## Authentication

Services should use an application API key (create one under the application in the dashboard). A key can only see and submit to the queues of its own application, so `queue` is resolved by name inside that application.

Scripts run by a person can pass `accessToken` instead; then refer to queues by `queueId`, or pass `applicationId` along with `queue`.

## Typed payloads

```ts
type Jobs = {
  'send-welcome-email': { email: string; name?: string };
  'generate-thumbnails': { url: string; widths?: number[] };
};

const client = new JobFlowClient<Jobs>();

// Type error: payload doesn't match 'send-welcome-email'
await client.jobs.create({ queue: 'email', name: 'send-welcome-email', payload: { url: 'x' } });
```

## Options

| Option      | Meaning                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `attempts`  | Total runs including the first. Defaults to the queue's setting.                                  |
| `backoff`   | `'fixed'`, `'exponential'`, `'custom'` or `{ type, delayMs, maxDelayMs, jitter, customDelaysMs }` |
| `priority`  | 0–100, higher runs sooner.                                                                        |
| `timeoutMs` | Per-attempt timeout.                                                                              |
| `delayMs`   | Run after a delay.                                                                                |
| `runAt`     | Run at a specific time (`Date` or ISO string). Overrides `delayMs`.                               |

## Idempotency and retries

Every `jobs.create` call sends an idempotency key. If you don't pass one, the client generates a UUID for that call, which makes its own retries (network errors, 429, 5xx; three by default) safe. Pass your own key, for example an order id, to also dedupe across processes:

```ts
await client.jobs.create({
  queue: 'billing',
  name: 'charge',
  payload,
  idempotencyKey: `charge:${order.id}`,
});
```

Keys are remembered for 24 hours. Reusing a key with a different payload returns a 409 `idempotency_conflict`.

JobFlow delivers jobs **at least once**. A worker can crash after your handler did its work but before the result was recorded, and the job will run again. Make handlers idempotent.

## Other calls

```ts
await client.jobs.get(id); // job with executions and event timeline
await client.jobs.list({ status: 'FAILED', limit: 50 });
for await (const job of client.jobs.iterate({ queueId })) {
  /* every page */
}
await client.jobs.waitFor(id, { timeoutMs: 30_000 });
await client.jobs.cancel(id);
await client.jobs.retry(id);
await client.jobs.replay(id);
await client.jobs.retryFailed({ queueId });

await client.queues.ensure(applicationId, 'email', { concurrency: 20, defaultMaxAttempts: 5 });
await client.queues.pause(queueId);

await client.schedules.create({
  queueId,
  name: 'nightly-report',
  jobName: 'daily-report',
  cronExpression: '0 2 * * *',
  timezone: 'Europe/Berlin',
});

await client.deadLetter.list({ queueId });
await client.deadLetter.bulkRetry({ queueId });
```

Errors are thrown as `JobFlowError` with `status`, `code`, `requestId` and, for validation errors, `details`.
