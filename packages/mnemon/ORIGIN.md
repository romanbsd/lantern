# Mnemon origin and ownership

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

This package is part of the pnpm workspace but is not yet called by a production
process or copied into a production image. Milestone M01 in
[the autonomous mobile-app company roadmap](../../docs/autonomous-mobile-app-company-milestone-plan.md)
first adds hard tenant namespaces and the Lantern adapter, then enables it.
Until that slice is complete, PostgreSQL `memory_records` and the existing
`CompanyMemory` implementation remain the only production memory path.

To verify the original clean checkout without synchronizing from it:

```sh
./scripts/mnemon.sh origin-check \
  /Users/roman/projects/mnemon-cpp/.worktrees/mnemon-ts/mnemon \
  d2c57d4eaf45c09e8c6f4bca4e6b1314bc0e619b
```
