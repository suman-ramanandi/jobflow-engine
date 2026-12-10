# 0009: scrypt for passwords

## Context

We need a memory-hard password hash without native build dependencies.

## Decision

Node's built-in `crypto.scrypt` with N=2^17, r=8, p=1, a 16 byte salt and 64 byte
key, stored with its parameters so they can be raised later. Verification uses
`timingSafeEqual`. Login against an unknown email still runs a hash so timing doesn't
reveal which accounts exist.

## Consequences

- Around 100ms per hash on typical hardware, and 128 MiB of memory per concurrent
  login. Login is rate limited.
- Argon2id would be the modern default, but needs a native module; revisit if that
  stops being a concern.
