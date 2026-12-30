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

Use Node.js 24–26 (CI uses 26), Git and the version of pnpm pinned in
[package.json](package.json). Check `pnpm --version` before installing. Build
from a recursive checkout because the build also compiles a vendor adapter.

```sh
git clone --recurse-submodules https://github.com/romanbsd/lantern.git
cd lantern
pnpm install --frozen-lockfile
./scripts/build.sh --runtime-only
pnpm exec vitest run packages/core/test/experiment-decision-policy.test.ts
```

This [first test](docs/getting-started.md#follow-one-decision) runs locally
without credentials. Rebuild after changing shared packages. Other packages
load their compiled exports from `dist/`. In an existing clone, restore the pinned
revisions with `git submodule update --init --recursive`.

### Full build and checks

The CMS build validates two database URLs and two secrets. Run the following
from the root in a subshell using the build-only values from
[CI](.github/workflows/ci.yml). Keep them out of deployed environments. Use
a clean checkout without local deployment files.

```sh
(
  set -e
  export PAYLOAD_DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build
  export LANTERN_DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build
  export PAYLOAD_SECRET=build-only-placeholder-value-32-characters
  export LANTERN_CMS_COMMAND_SECRET=build-only-command-value-32-characters
  pnpm build
  pnpm generate:check
  pnpm typecheck
  pnpm test
)
```

`pnpm typecheck` checks the workspace projects, then checks test fixtures and
development scripts with `tsconfig.lint.json`. Run `pnpm lint` before submitting.
CI runs both checks. The broader
`pnpm check` includes formatting, lint, type checks,
unused exports, unit and replay suites, workflow tests and shell checks.
A default test run skips opt-in database tests.

For documentation, run `node scripts/check-doc-links.mjs` after staging the
intended files. The checker verifies relative inline link paths against the
Git index. Review anchors and external URLs separately.

## Tests

Use a **disposable PostgreSQL 18 database with pgvector**. The suites create
and drop database objects. Keep the opt-in scoped to one command. For example,
with an isolated fixture named `lantern_test` and its URL already exported as
`DATABASE_URL`, run this from the built workspace.

```sh
LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run --no-file-parallelism packages/db/test/growthbook-experiment-store.integration.test.ts
```

Run suites serially to avoid races installing extensions. The
[validation guide](docs/development-validation.md) includes a local database
fixture and the maintainer release checks.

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

A useful first change is a refusal case in an existing policy test, a sanitized
provider fixture or a reproducible setup fix. Search existing issues first.
Include the starting revision, what you expected, the observed behavior and a
minimal reproducer. For sensitive issues use [private reporting](SECURITY.md).

1. Branch from `master` and keep the change scoped.
2. Include tests and update public docs in `docs/` when behavior changes.
3. Describe the risk, the validation performed, and any known limitations.
4. Do not commit `.env` files, credentials, private keys, customer data, or
   internal planning documents.
5. If you used an AI assistant, say so and review every generated change as your
   own.

Security issues follow [`SECURITY.md`](SECURITY.md), not the public issue tracker.
