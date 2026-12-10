# Architecture decision records

Short notes on choices that shaped the code, so the reasoning survives the people.
Add a new one rather than rewriting an old one; mark the old one superseded.

| #                                        | Decision                                                  | Status   |
| ---------------------------------------- | --------------------------------------------------------- | -------- |
| [0001](0001-modular-monolith.md)         | One codebase, three processes                             | Accepted |
| [0002](0002-postgres-source-of-truth.md) | Postgres is the source of truth, BullMQ moves jobs        | Accepted |
| [0003](0003-transactional-outbox.md)     | Transactional outbox for events                           | Accepted |
| [0004](0004-at-least-once-delivery.md)   | At-least-once delivery                                    | Accepted |
| [0005](0005-tenant-isolation.md)         | Row-level tenant scoping in the application               | Accepted |
| [0006](0006-scheduling.md)               | Schedules on BullMQ job schedulers plus idempotency keys  | Accepted |
| [0007](0007-auth-tokens.md)              | Memory-only access tokens, rotating cookie refresh tokens | Accepted |
| [0008](0008-api-key-storage.md)          | API keys as prefix + SHA-256 hash                         | Accepted |
| [0009](0009-password-hashing.md)         | scrypt for passwords                                      | Accepted |
| [0010](0010-row-level-security.md)       | Postgres row-level security under the application scoping | Accepted |
