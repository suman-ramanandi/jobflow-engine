# Final audit and hardening plan

This is the second pass over JobFlow Engine, on `main` at `8ceeedf` (2026-12-10). The
first pass, merged in PR #4, is in [docs/audit/](audit/ENGINEERING_AUDIT.md): it found
and fixed nine defects (stale-worker overwrites, Redis data loss, outcome writes during
a Postgres outage, stale roles, an owner-demotion race and four smaller ones), each with
a regression test. This document does not repeat that work. It records what is still
open, what this pass found, and the order in which it is being fixed.

Implementation status is updated as each item lands.

## Method

The repository was searched for `TODO`, `FIXME`, `HACK`, placeholder and mock code (none
outside test fixtures), every claim in `README.md` and `BUILD_PROGRESS.md` was checked
against the code, and the areas the first audit did not test were read again: API key
rotation, log redaction, raw SQL, graceful shutdown, retention cascades, CI and the
benchmark. Severity: **Critical** = exploitable or data-destroying in normal use;
**High** = loss, stuck jobs or cross-tenant exposure; **Medium** = realistic but
specific; **Low** = hardening or completeness.

No Critical findings. No raw SQL is built from strings (`$queryRaw` tagged templates
only; `$executeRawUnsafe` appears once, in the test database setup). Request logs redact
authorization headers, cookies, passwords, tokens and key material.

## Findings

| Id  | Severity | Finding                                                                                                                                                                                                                                                               | Evidence                                                    | Fix                                                                                                | Status  |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------- |
| A1  | Medium   | An open WebSocket keeps receiving its organization's events for up to 15 minutes after the user is removed or the session is logged out.                                                                                                                              | `events.gateway.ts` checks membership only at the handshake | Broadcast membership changes over Redis; every API instance drops those sockets                    | Done    |
| A2  | Medium   | Members can only be added if they already have an account; there are no invitations. README lists this as a limitation.                                                                                                                                               | `organizations.service.ts#addMember`                        | Invitation tokens (hashed, single use, expiring), email via the worker                             | Done    |
| A3  | Medium   | No tracing. A slow or failed job can't be followed from the HTTP request through Redis to the worker.                                                                                                                                                                 | No OpenTelemetry dependency; README "Known limitations"     | OTel SDK in all three services, context carried in job data, Collector config                      | Done    |
| A4  | Medium   | Tenant isolation is enforced only in application code. One missing `tenantScope` would be a cross-tenant leak with nothing underneath to stop it.                                                                                                                     | `principal.ts#tenantScope`; no policies in migrations       | Postgres RLS on tenant tables as a second layer (trade-offs below)                                 | Done    |
| A5  | Medium   | The dashboard has no automated tests at all; CI never runs a browser.                                                                                                                                                                                                 | No `*.spec.ts` under `apps/dashboard`; `ci.yml`             | Playwright E2E against the compose stack in CI                                                     | Done    |
| A6  | Low      | Dashboard served without a Content-Security-Policy.                                                                                                                                                                                                                   | `infrastructure/nginx/default.conf`                         | CSP with a hash for the inline theme script                                                        | Done    |
| A7  | Low      | CI jobs run with the repository's default token permissions; actions pinned to moving tags.                                                                                                                                                                           | `.github/workflows/ci.yml`                                  | `permissions: contents: read`, Dependabot for actions and npm                                      | Done    |
| A8  | Low      | API key rotation, grace periods, expiry and malformed keys have no tests.                                                                                                                                                                                             | `api-keys.service.ts#rotate`; no test mentions it           | Negative tests for each                                                                            | Done    |
| A9  | Low      | The benchmark exists but no measured numbers are documented, so performance claims can't be checked.                                                                                                                                                                  | `scripts/benchmark/README.md`                               | Run it, publish raw output with hardware and settings                                              | Done    |
| A10 | Low      | Dashboard aggregate queries scan the tenant's history (82–115 ms at 500k jobs).                                                                                                                                                                                       | [SCALABILITY_AUDIT.md](audit/SCALABILITY_AUDIT.md) P1       | Per-queue counters or short per-org cache                                                          | Done    |
| A11 | Low      | Name search with no match scans the tenant's jobs (139 ms at 500k).                                                                                                                                                                                                   | SCALABILITY_AUDIT.md P2                                     | `pg_trgm` index                                                                                    | Done    |
| A12 | Low      | Two tabs refreshing at the same instant revoke the session family (fails safe: logout).                                                                                                                                                                               | `auth.service.ts#refresh`                                   | Short grace window returning the same successor                                                    | Done    |
| A13 | Low      | Shared (org-less) workers' hostnames and load are visible to every tenant.                                                                                                                                                                                            | `workers.controller.ts`                                     | Show shared workers as anonymous capacity                                                          | Done    |
| A15 | Low      | A job could lose its `job.waiting` event: it was written after the BullMQ add, and a worker that claimed the job first made the row `ACTIVE`, so the event was skipped and the job timeline showed created → started. Found when a system test failed intermittently. | `job-submission.ts#enqueueJob`                              | Record `job.waiting` in the transaction that makes the job waiting                                 | Done    |
| A16 | Low      | The Docker quick start copies `.env.example`, whose `SMTP_URL=smtp://localhost:1025` Compose passed into the containers, where localhost is not Mailpit: example emails failed silently.                                                                              | `docker-compose.yml`, `.env.example`                        | Compose reads `COMPOSE_SMTP_URL` (default Mailpit); empty URLs in `.env` count as unset            | Done    |
| A14 | Info     | All 29 commits by the assistant were authored as `Claude <noreply@anthropic.com>`, which is why Claude is listed as a contributor. Not a defect; see below.                                                                                                           | `git log --format='%an <%ae>'`                              | Future commits authored as the repository owner with a Claude co-author trailer; history untouched | Decided |

### README and BUILD_PROGRESS against the code

Everything listed as built exists and is exercised by tests, with these exceptions,
already corrected or tracked: the Redis-wipe recovery claim (false before PR #4, now
true and tested), "a job can't be recorded as running twice" (replaced by an accurate
description of fencing), and the four "Not done yet" items in BUILD_PROGRESS (A2 to A5).

## RLS trade-offs (A4)

Row-level security only helps if the database role the app uses is subject to it and
the tenant is set for every statement. That changes how the services talk to Postgres:

- **Tenant context.** Every tenant-scoped query must run in a transaction that first
  does `SELECT set_config('app.organization_id', $1, true)`. The `true` makes it
  transaction-local, so a pooled connection can't carry it into the next request.
- **Who bypasses it.** The worker, scheduler, outbox relay and login/registration read
  across tenants by design. They keep running as the table owner, which policies don't
  apply to. Tenant requests switch to a `NOLOGIN` role, `jobflow_tenant`, in the same
  transaction-local `set_config` call, so RLS constrains the request path, which is
  where a forgotten filter would leak. (Implemented this way rather than with a second
  login role: see [ADR 0010](adr/0010-row-level-security.md).)
- **Cost.** One extra round trip per request transaction and a policy predicate on each
  query. The predicate is on `organizationId`, which leads every tenant index already.
- **Risk.** Forgetting to set the context fails closed (no rows), which shows up in
  tests rather than in production data.

The application-level `tenantScope` stays; RLS is the net under it.

## Plan

Each step is its own commit with tests. Step 1 was PR #5; steps 2 to 6 waited for it to
merge and went up together as PR #13, one commit per step, so they can still be reviewed
one at a time.

1. Audit report (this file), WebSocket revocation (A1), dashboard CSP (A6), CI
   permissions and Dependabot (A7), API key negative tests (A8).
2. Organization invitations (A2).
3. OpenTelemetry (A3).
4. Row-level security (A4).
5. Playwright E2E in CI (A5).
6. Benchmark run with published raw results (A9).
7. Portfolio documentation: README, system design, interview guide, real screenshots.

A10 to A13 were fixed afterwards in one follow-up PR: a refresh grace window for two
tabs (A12), shared workers shown as anonymous capacity (A13), a trigram index for name
search (A11), and indexes plus a 5 s overview cache for the dashboard (A10). The
overview's status counts still scan a tenant's jobs; a counters table is the next step
and is not worth its complexity at this project's scale.

## Delivery guarantees

JobFlow delivers jobs **at least once**. A handler can run more than once (worker crash,
lock loss, a result that couldn't be written). Only one run's outcome is recorded, but
side effects of the others have already happened, so handlers must be idempotent, for
example by keying external effects on the job id. Exactly-once execution is not claimed
anywhere.

## Commit authorship (A14)

GitHub lists Claude as a contributor because the first 29 commits were authored as
`Claude <noreply@anthropic.com>`: that was the identity the assistant committed with
before anyone chose one. Contributor lists are built from commit authors (and from
`Co-Authored-By` trailers on commits).

What was decided, and why:

- **Published history is not rewritten.** Changing the author on pushed commits means
  force-pushing `main`, which breaks every clone and fork, and it would misstate who
  wrote that code. The commits stay as they are.
- **From the second audit on, commits are authored as Suman Ramanandi** (set in the
  repository's local git config), with a `Co-Authored-By: Claude` trailer. That is what
  happened: Suman owns and directs the work, and the assistant wrote much of the code.
  Removing the trailer to change the contributor graph would be the same
  misrepresentation in the other direction.
- To keep committing that way on any machine, set the identity once per clone:

  ```sh
  git config user.name "Suman Ramanandi"
  git config user.email "<the email on your GitHub account>"
  ```

  Commits written without the assistant simply have no trailer.
