# Contributing

Thanks for helping. Setup, test commands and conventions are in
[docs/development](docs/development/README.md).

Before opening a pull request:

1. `pnpm format && pnpm lint && pnpm typecheck && pnpm test`
2. Run the integration tests if you touched the API, worker, scheduler or schema.
3. Add a test for the behaviour you changed. Bug fixes start with a failing test.
4. Add a line to `CHANGELOG.md` under "Unreleased" if users would notice the change.
5. Larger design changes get a short ADR in `docs/adr`.

Keep pull requests to one concern. Refactors and behaviour changes are easier to
review separately.

Found a security problem? Please don't open an issue; see [SECURITY.md](SECURITY.md).
