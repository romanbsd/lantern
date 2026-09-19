# Mnemon origin and ownership

## Cross-project reconciliation

On 2026-09-20, Lantern reviewed the in-house Mnemon copy introduced by CompCRM
commit `b575403b`. Correctness fixes for conflict classification, embedding
configuration, PostgreSQL row mapping, and transaction cleanup were ported and
adapted to Lantern. Lantern's additional parity/VCR tooling, shared-pool
integration, and concurrent pgvector-extension bootstrap handling remain
Lantern-owned differences; the CompCRM package is not an upstream dependency.

This is Lantern-owned in-house source for its derived memory index. It was
initially copied from the TypeScript Mnemon implementation below; it is not a
submodule, vendored dependency, or pass-through upstream package. Changes,
releases, migrations, and compatibility decisions are owned in this repository.

- Original repository: <https://github.com/mnemon-dev/mnemon>
- Imported from: `/Users/roman/projects/mnemon-cpp/.worktrees/mnemon-ts/mnemon`
- Source revision: `d2c57d4eaf45c09e8c6f4bca4e6b1314bc0e619b`
- Package version: `0.1.0`
- License: MIT; see [LICENSE](LICENSE)
- Imported on: 2026-09-03

The initial import contains source, tests, configuration, and parity
documentation. Generated `dist`, parity reports, dependency directories,
caches, the npm lockfile, and the standalone development Compose files were
intentionally omitted. Lantern uses the root pnpm lockfile and owns deployment
of the shared PostgreSQL service.

This package is part of the pnpm workspace and is used by Lantern's derived
memory backend through hard application-scoped namespaces and an injected
shared PostgreSQL pool. Authoritative records remain in Lantern's operational
tables; Mnemon remains a rebuildable retrieval index rather than a source of
truth.

To verify the original clean checkout without synchronizing from it:

```sh
./scripts/mnemon.sh origin-check \
  /Users/roman/projects/mnemon-cpp/.worktrees/mnemon-ts/mnemon \
  d2c57d4eaf45c09e8c6f4bca4e6b1314bc0e619b
```
