# 0008: API keys as prefix + SHA-256 hash

## Context

Services authenticate with long-lived keys. Storing them in plain text means a
database read is a full compromise; a slow password hash would make every API call
expensive.

## Decision

Keys look like `jf_<12 hex prefix>_<43 char base64url secret>`. We store the prefix
and the SHA-256 of the secret part, look up by prefix and compare hashes in constant
time. The full key is shown once at creation. Keys can expire, be revoked, and be
rotated with a grace period during which the old key still works.

## Consequences

- 256 bits of random secret make a fast hash safe; there is nothing to brute force.
- The prefix in logs and the UI identifies a key without revealing it.
- Lost keys can't be recovered, only rotated.
