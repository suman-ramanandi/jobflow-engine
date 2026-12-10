# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[security advisories](https://github.com/suman-ramanandi/jobflow-engine/security/advisories/new)
for this repository, not in public issues. Include what you found, how to reproduce
it and what an attacker could do with it.

You should hear back within a few days. Once a fix is ready we'll agree on a
disclosure date with you and credit you if you'd like.

## Supported versions

Only the latest release on `main` gets security fixes for now.

## Hardening checklist for deployments

- Serve over HTTPS and set `COOKIE_SECURE=true` and the exact `PUBLIC_ORIGIN`.
- Generate long random `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and
  `POSTGRES_PASSWORD`; keep `.env` readable only by the deploying user.
- Never expose Postgres or Redis to the internet.
- Set `METRICS_TOKEN`, or keep `/api/v1/metrics/prometheus` off the public proxy (the
  bundled nginx blocks it).
- Give each service its own API key and revoke keys you no longer use.
- Treat job payloads as data your handlers must validate; workers run with whatever
  access their environment gives them.
