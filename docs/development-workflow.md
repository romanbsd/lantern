# Faster development without weaker acceptance

Cheap iteration checks are **not** slice acceptance. Full coverage, production
builds, relevant real-PostgreSQL suites, and completed OCR remain required.
Operational memory and graph results are advisory, not execution authority.

## Start a slice

Use a dedicated worktree when other agents are active. Record a fixed base commit,
the user-visible outcome, non-goals, owned seams, and the adverse-case matrix before
editing. Search Hindsight first; read relevant pages, verify live source, and
capture a new initiative before implementation. Avoid repeating broad retrieval
after compaction: use one bounded, commit-bound context packet.

```sh
node scripts/slice-context.mjs HEAD
node scripts/configure-development-tools.mjs --check
node scripts/development-doctor.mjs HEAD
```

The packet contains changed paths, affected workspace packages, the source
fingerprint, and explicit `not_checked` graph/memory states. It never fabricates
freshness. It bounds path output at 60 entries and reports omissions. Global
configuration/script/fixture changes conservatively affect all packages.

## Iterate cheaply

```sh
./scripts/dev-check.sh --from HEAD --test scripts/test/development-workflow.test.ts
```

This checks generated model consistency, changed-file formatting/lint, dependency
builds and affected typechecks, then named tests or Vitest's related tests. Static
test selection cannot discover every dynamic import, SQL migration, provider
boundary or policy dependency. Check the [seam recipes](development-seams.md).

Reports and private logs live under ignored `.lantern-dev/`. Reports include
elapsed times, exit codes, source fingerprint, Node version and committed range.
`acceptance: false` is intentional even when these checks pass. Source/HEAD changes
during a measured phase mark its evidence stale. Never log environment values.

Turborepo 2.11.7 caches deterministic **local** library build/typecheck tasks.
Runtime identity (`Node:platform:architecture`) is included by `dev-check` through
`LANTERN_TASK_RUNTIME`; `NODE_OPTIONS`, the lockfile, shared source/schema and TS
configuration also invalidate tasks. Cross-package source inputs are deliberately
conservative until finer dependency selection is proved safe. Build output is
`dist/**`; incremental no-emit metadata uses a separate `.turbo` file. App builds
and app typechecks are not cached. No tests, database mutations, live reads,
readiness checks or OCR results are cached as successful validation.

Do not invoke cached tasks with an omitted runtime identity or use remote caches
for private outputs. Final `quality.sh` and `build.sh` retain their existing direct
commands rather than trusting a task-cache hit as final acceptance.

## Measure the complete gates once code is stable

```sh
node scripts/measure-phase.mjs quality -- ./scripts/quality.sh
node scripts/measure-phase.mjs build -- ./scripts/build.sh
```

The build still needs its documented database and CMS environment. Integration
tests still require `LANTERN_INTEGRATION_TESTS=1` and a safe `DATABASE_URL`.
Never change source or shared `dist` artifacts while a gate runs. Fix failures
with focused tests first; invalidate affected evidence before final sign-off.
The phase wrapper records one phase, not a complete acceptance verdict.

## Review a fixed committed range

```sh
./scripts/review-slice.sh --from HEAD~1 --preview
./scripts/review-slice.sh --from HEAD~1
```

The wrapper requires a clean checkout at the target commit. It resolves immutable
SHA endpoints, previews before the first review, uses configured provider/model,
and preserves medium effort, concurrency 3, timeout 4. It never accepts
`--provider` or `--model`. The default per-run token budget is 1,000,000; budget
exhaustion is incomplete review, **not** acceptance. Increase a budget explicitly
only after inspecting the reported coverage and cost.
Successful previews return exit code **2**, not the clean-review acceptance code
0; incomplete review/findings return 1. Do not use preview as a CI approval gate.

Resume with the printed wrapper report path, not the raw OCR JSON:

Pass `--resume` followed by the `reportPath` printed by your first run.
Resume requires unchanged source fingerprint and range and
never combines `--preview` with `--resume`. Finish unfinished review before editing
if practical, fix all verified findings together, and review the new fix range.
Never blindly restart the entire slice to recover one timeout.

Acceptance requires terminal completion, exact selected item identities and
fingerprints covered once by completed/reused items, no failures/waivers/tool
failures, and no findings. Zero selected files is `not_reviewed`, not clean.
Excluded tests/docs require local inspection. Unexpected/malformed OCR output,
nonzero process exit, changed source and missing fields all fail closed. Raw OCR
artifacts may contain private source; keep them local and owner-only.

## Configure memory and reviewer context

```sh
node scripts/configure-development-tools.mjs --check
node scripts/configure-development-tools.mjs --apply
```

This is an explicit user-machine operation. It preserves credentials and OCR
provider/model, creates owner-only recoverable backups, updates only Lantern's
Hindsight bank and named OCR MCP server, and writes each config atomically.
Existing configured tools are retained. Restart the coding session for Hindsight
settings to take effect. Lantern uses page retrieval, concise extraction and
bounded recent full-diff ingestion (50 commits), plus a focused development-recipes
page. Do not backfill the entire repository or refresh every page on each turn.

The OCR bridge advertises only Lantern-scoped read tools; graph writes, other
projects, outside paths and foreign qualified symbols are refused. Verify its
startup and graph coverage before relying on it. A configured MCP entry is not
proof that the server connected; OCR can otherwise fall back to its file tools.

```sh
codebase-memory-mcp cli index_status '{"project":"Users-roman-projects-lantern"}'
codebase-memory-mcp cli index_repository '{"repo_path":"/Users/roman/projects/lantern"}'
```

Refresh after merges and when touched-path coverage is stale. Current host
0.11.0 reports an unverified/pre-coordination active daemon and refuses refresh;
do not kill other sessions automatically. Restart existing graph clients together
when convenient, then refresh and verify the index. Until then use scoped source
fallback and state that graph freshness is blocked.

## Benchmark before enabling optimizations

```sh
node scripts/benchmark-vitest.mjs --profile pure --runs 2 --compare-isolation
node scripts/benchmark-vitest.mjs --profile http --runs 2
node scripts/benchmark-vitest.mjs --profile vcr --runs 2
```

Benchmarks record every trial and medians, fail if any trial fails, and never alter
configuration. Isolation comparison is restricted to pure suites; HTTP and VCR
remain isolated. Database integration flags/URL are removed from benchmark children.
The production test gate retains isolation and original coverage thresholds.

## Execution ledger and evidence

| Item                           | Owner   | Acceptance and test oracle                                                                                                                                          | State                                           |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| D01 review/phase tooling       | Primary | Fake process exits, malformed/incomplete coverage, exact fixed ranges, resume/no provider override; actual OCR on this committed change                             | Implemented; validating                         |
| D02 context/recipes/MCP        | Primary | Changed/untracked inputs, dependent closure, read-only/cross-project refusals, config preservation/idempotency; graph refresh succeeds only with coordinated daemon | Implemented; refresh blocked by existing daemon |
| D03 caching/benchmarks/harness | Primary | Real local cache misses/hits and source invalidation, independent trial medians/refusals, unchanged publisher behavior in unit and PostgreSQL paths                 | Implemented; validating                         |

Baseline from the prior slice: four OCR reports totalled 10,282,296 tokens,
including 8,982,400 cache-read tokens, over 1,604.638 seconds. Five full-test
phases totalled 854.6 seconds and reported 81–84% tracked time in imports. These
are measured tool reports, not billing totals or a promised speedup.

## Initial implementation validation

The isolated production build passed (206.2s), and the complete uncached quality
gate passed (3,834 tests plus 23 strict replay tests; function coverage 85.18%).
That evidence refers to implementation commit `1866303`; review fixes are validated
separately before final acceptance. The moved publisher suite preserved 119 unit
and 46 real-PostgreSQL cases. New workflow refusals are exercised through actual
process exits, fixed Git repositories and persisted report state.

Measured iteration workspace time dropped from 22.305s cold to 3.490s warm. An
isolated real-Turborepo fixture verified cache miss/hit, deleted-output restoration,
source invalidation and runtime-identity invalidation against independently specified
`first`/`second` artifact values. Pure-suite medians were 622.5ms isolated versus
587ms shared; the small gain does not justify changing default isolation. Isolated
HTTP and replay-profile medians were 853ms and 15,435.5ms.

OCR resumed only unfinished items until all 33 were covered. The completed report
retained one tool failure caused by a refused guessed project alias, so it was not
accepted as clean. Verified fixes include array scope validation, preserving hard
failures, safe non-Error rejection handling, failed-trial medians, preview exit 2,
incremental state inside cached outputs, all app cache opt-outs, helper type reuse,
explicit canonical project schema, and linting the new `.mjs` tools.

The suggestion to retain database credentials for HTTP/VCR benchmarks is not
applied: the explicitly selected profiles use service fakes and strict recordings,
not PostgreSQL, and must never accidentally exercise a live database. POSIX dev
shortcuts intentionally support Linux/macOS, like the existing shell scripts.
The exact PostgreSQL suite exclusion is intentional and bounded; it does not
silently remove other integration suites. Its opt-in path was actually exercised.

Final fix-range OCR and quality evidence follows after validation; no incomplete
or failed-tool report is treated as acceptance.
