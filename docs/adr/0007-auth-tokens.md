# 0007: Memory-only access tokens, rotating cookie refresh tokens

## Context

The dashboard needs sessions that survive a reload without putting a long-lived
bearer token where injected script can read it.

## Decision

Login returns a 15 minute JWT that the dashboard keeps in memory only, and sets an
opaque refresh token as an httpOnly, SameSite=Strict cookie limited to
`/api/v1/auth`. Refresh rotates the token; each token belongs to a family, and
presenting an already-rotated token revokes the family. Refresh and logout also check
the `Origin` header against the allowed origins. Socket.IO connections authenticate
with the access token in the handshake and are told to reconnect when it expires.

## Consequences

- XSS can still act as the user while the page is open, but can't walk away with a
  token that outlives the session.
- A stolen refresh token is detected the first time both parties use it.
- The API and dashboard must share a site (Compose serves both through one nginx).
