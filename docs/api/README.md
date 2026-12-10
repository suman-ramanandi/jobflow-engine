# API notes

The full, always-current reference is the OpenAPI document served by the API at
`/api/docs` (JSON at `/api/docs-json`). This page covers the conventions that a
generated reference doesn't explain well.

Base path: `/api/v1`.

## Authentication

Two kinds of credentials, both sent as `Authorization: Bearer <token>`:

- **User access token** from `POST /auth/login` or `/auth/register`. Valid for 15
  minutes; `POST /auth/refresh` (cookie based) gets a new one. Scoped to one
  organization at a time; `POST /auth/switch-organization` changes it.
- **API key** (`jf_...`) created under an application. Acts with the developer role,
  limited to that application. Keys can use jobs, queues (read, create, update,
  pause), schedules and the dead letter queue. Organization, member, application and
  key management need a user.

Roles: viewer (read), developer (operate jobs, queues, schedules), admin (manage
applications, keys, members, audit log), owner (everything, including other owners).

## Responses

Successful responses wrap the payload:

```json
{ "data": { "id": "..." } }
```

Lists add paging info:

```json
{ "data": [], "meta": { "limit": 50, "nextCursor": "MjAyNi0xMi0xMFQwNTo..." } }
```

Pass `cursor=<nextCursor>` to get the next page; `nextCursor: null` means you're done.
Cursors are opaque and stable under inserts. `limit` goes up to 200.

Errors have one shape:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "Request validation failed",
    "details": ["name must be shorter than or equal to 128 characters"],
    "requestId": "b5f0c1c6-..."
  }
}
```

Codes you'll see: `validation_failed` (400), `unauthorized` (401), `forbidden` (403),
`not_found` (404), `conflict` and `idempotency_conflict` (409), `payload_too_large`
(413), `rate_limited` (429), `database_unavailable` (503), `internal_error` (500).
Resources in another tenant are reported as `not_found`.

Every response has `X-Request-Id` (yours, if you sent one). Quote it when reporting a
problem; it's in the logs and the audit log.

## Creating jobs

```http
POST /api/v1/jobs
Idempotency-Key: order-1234-receipt

{
  "queue": "email",                 // or "queueId"; "queue" needs "applicationId" when using a user token
  "name": "send-receipt",
  "payload": { "orderId": 1234 },
  "options": {
    "priority": 50,                 // 0-100, higher first
    "attempts": 5,
    "backoff": { "type": "exponential", "delayMs": 1000, "maxDelayMs": 60000, "jitter": 0.2 },
    "timeoutMs": 30000,
    "delayMs": 0                    // or "runAt": "2026-12-24T09:00:00Z"
  }
}
```

Unset options fall back to the queue's defaults. With an `Idempotency-Key`, repeating
the request within 24 hours returns the original job and `Idempotent-Replayed: true`;
reusing the key with a different body returns 409.

## Endpoints

|               |                                                                                                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth          | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/switch-organization`, `GET /auth/me`                                                                                   |
| Organizations | `GET/POST /organizations`, `GET/PATCH /organizations/current`, `GET/POST /organizations/current/members`, `PATCH/DELETE /organizations/current/members/:id`, `GET /organizations/current/audit-logs` |
| Invitations   | `GET/POST /organizations/current/invitations`, `DELETE /organizations/current/invitations/:id` (admin); `GET /invitations/:token` (public preview), `POST /invitations/:token/accept`                |
| Applications  | `GET/POST /applications`, `GET/PATCH/DELETE /applications/:id`                                                                                                                                       |
| API keys      | `GET/POST /applications/:id/api-keys`, `POST .../:keyId/rotate`, `DELETE .../:keyId`                                                                                                                 |
| Queues        | `GET/POST /queues`, `GET/PATCH/DELETE /queues/:id`, `POST /queues/:id/pause`, `POST /queues/:id/resume`                                                                                              |
| Jobs          | `GET/POST /jobs`, `GET/DELETE /jobs/:id`, `POST /jobs/:id/retry`, `/cancel`, `/replay`, `PATCH /jobs/:id/priority`, `POST /jobs/retry-failed`                                                        |
| Dead letter   | `GET /dead-letter`, `GET /dead-letter/reasons`, `POST /dead-letter/:id/retry`, `POST /dead-letter/bulk-retry`                                                                                        |
| Schedules     | `GET/POST /schedules`, `GET/PATCH/DELETE /schedules/:id`, `GET /schedules/:id/runs`, `POST /schedules/:id/pause`, `/resume`                                                                          |
| Workers       | `GET /workers`, `GET /workers/:id`                                                                                                                                                                   |
| Events        | `GET /events` (job event history)                                                                                                                                                                    |
| Metrics       | `GET /metrics?range=1h\|24h\|7d` (dashboard JSON), `GET /metrics/prometheus`                                                                                                                         |
| Health        | `GET /health` (process up), `GET /ready` (Postgres and Redis reachable)                                                                                                                              |

### Invitations

An admin invites an email address with a role (only owners can invite owners). The API
creates a 256-bit random token, stores its SHA-256, and emails a link to
`PUBLIC_URL/invite/<token>` when `SMTP_URL` is set. The response also carries the link and
`emailSent`, so an admin can pass it on when mail isn't configured or fails.

The link is single use and expires after `INVITATION_TTL_HOURS` (default 168). Inviting
the same address again revokes the pending one. Accepting requires being signed in as
the invited address: a forwarded link is refused with 403. Unknown, used, revoked and
expired tokens all return the same 404. Two concurrent accepts of one token produce one
membership; the other gets 410.

`GET /queues/:id` includes live counts by status, recent failure rate, oldest waiting
job, workers online and a health verdict (`healthy`, `degraded`, `failed`) with the
reasons.

## Live events

Connect with Socket.IO on path `/socket.io`, passing the access token:

```ts
const socket = io('https://jobflow.example.com', {
  path: '/socket.io',
  transports: ['websocket'],
  auth: (cb) => cb({ token: currentAccessToken() }),
});
socket.emit('subscribe', { types: ['job.*'], queueIds: ['...'] });
socket.on('event', (event) => console.log(event.type, event.data));
socket.on('auth_expired', () => {
  /* refresh the token, then socket.connect() */
});
```

You receive events for your current organization only. With no `subscribe` call you
get everything; the filter accepts `types` (exact or `job.*` style), `queueIds` and a
single `jobId`.

Event types: `job.created`, `job.waiting`, `job.started`, `job.completed`,
`job.failed`, `job.retrying`, `job.cancelled`, `job.stalled`, `job.dead_lettered`,
`worker.online`, `worker.offline`, `queue.paused`, `queue.resumed`.

```json
{
  "id": "1842",
  "type": "job.failed",
  "organizationId": "...",
  "occurredAt": "2026-12-10T05:59:01.102Z",
  "data": {
    "jobId": "...",
    "queueId": "...",
    "name": "send-receipt",
    "attempt": 3,
    "error": "SMTP 451"
  }
}
```

## Prometheus

`GET /api/v1/metrics/prometheus` exposes `jobflow_api_http_request_duration_seconds`,
`jobflow_queue_jobs{queue_id,queue,state}`, `jobflow_workers{status}`,
`jobflow_outbox_backlog`, plus default Node metrics. Set `METRICS_TOKEN` to require a
bearer token. The Compose nginx does not expose this path publicly.

Each worker serves `/metrics` on `WORKER_HTTP_PORT` (9464) with
`jobflow_worker_jobs_total{queue,outcome}`, `jobflow_worker_job_duration_seconds` and
`jobflow_worker_active_jobs`.
