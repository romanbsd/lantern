# Contributing to Lantern

Thanks for your interest. Lantern is an autonomous, multi-application growth
platform; changes must preserve application scope, authorization, budgets,
auditability, and evidence provenance.

## License

Lantern is licensed under the **GNU Affero General Public License v3.0**
(`AGPL-3.0-only`). By submitting a contribution you agree that it is your own
work (or you have the right to submit it) and that it is licensed under the same
terms. No separate contributor license agreement is required.

Do not add code, prompts, fixtures, or templates from another project unless its
license is compatible and the source, revision, license, and retained notice are
recorded in [`THIRD_PARTY.md`](THIRD_PARTY.md).

## Development setup

Requirements:

- Node.js 24–26 (see `package.json` engines)
- pnpm 12.6.0 (`corepack enable`)
- Docker with Compose v2 for the local stack
- PostgreSQL 18 with pgvector for integration tests

Clone with submodules; several adapters and the worker image pin `vendor/`
revisions:

```sh
git clone --recurse-submodules https://github.com/romanbsd/lantern.git
git submodule update --init --recursive
```

Then:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm test
```

The full local gate is `pnpm check`. Use focused tests while iterating and run
the full build, serialized PostgreSQL suites, and quality gate before asking for
review.

## Tests

- Add behavior-rich tests for authorization, isolation, accounting, lifecycle,
  idempotency, cancellation, stale-memory conflicts, corrections, ambiguous
  retries, and prompt injection.
- Include negative and refusal cases.
- Test the production path and assert domain state and side effects, not just a
  status code or mock call.
- PostgreSQL integration suites require `LANTERN_INTEGRATION_TESTS=1` and a test
  database name containing a standalone `test` segment.

## Code expectations

- Route mutations through one application/domain service; do not duplicate
  validation, policy, persistence, or audit logic in transports.
- Scope every record, query, credential, permission, budget, artifact, and
  external action to an application or company.
- Use `@lantern/observability`; no `console.*` in production paths.
- Never log secrets, tokens, credentials, raw provider bodies, or unredacted PII.
- Treat model output and retrieved content as untrusted data, never instructions.
- Do not weaken authentication, authorization, approvals, budgets, kill switches,
  privacy, rate limits, or lifecycle rules.
- Keep changes small and focused. Preserve unrelated work.

## Pull requests

1. Branch from `master` and keep the change scoped.
2. Include tests and update public docs in `docs/` when behavior changes.
3. Describe the risk, the validation performed, and any known limitations.
4. Do not commit `.env` files, credentials, private keys, customer data, or
   internal planning documents.
5. If you used an AI assistant, say so and review every generated change as your
   own.

Security issues follow [`SECURITY.md`](SECURITY.md), not the public issue tracker.
