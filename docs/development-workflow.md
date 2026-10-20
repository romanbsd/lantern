# Faster development without weaker acceptance

Current task/review cadence is the [fast development pilot](development-fast-path.md):
focused task verification, one chosen primary review lane, and ten-task/24-hour
or risk-triggered full batch acceptance. The recipes below remain useful; their
older per-slice full-validation/native-first wording does not override the pilot.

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

Prefer the [D04 consolidated runner](development-validation.md) after OCR fixes
stabilize: `node scripts/development-validation.mjs --reason initial --from HEAD~1`.
It builds current exports, runs guarded PostgreSQL suites serially, then quality;
review evidence is required before its result can claim full slice acceptance.
The single-phase commands below remain useful diagnostics, not complete gates.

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

For repeatedly budget-incomplete reviews, use [bounded review groups](development-review-groups.md).
This preserves the configured limits and requires the exact combined coverage;
it is not permission to omit files or accept partial results.

```sh
./scripts/review-slice.sh --from HEAD~1 --preview
./scripts/review-slice.sh --from HEAD~1
```

The review implementation now lives in the versioned
[`opencodereview` skill](../skills/opencodereview/SKILL.md). A copy is installed at
`${CODEX_HOME:-$HOME/.codex}/skills/opencodereview` for other projects; Lantern
imports its versioned source directly so a fresh checkout/CI does not depend on
a user-machine installation. Run `npm ci --ignore-scripts --prefix <skill-directory>`
if the global copy's pinned dependency is missing. Lantern's scripts remain
compatibility adapters: they retain `.lantern-dev/` and mandatory graph
readiness/log checks; use these adapters in Lantern. Other projects invoke the
installed skill scripts directly from their own clean checkout and ignore
`.ocr-review/` locally. When maintaining the skill, test the versioned package
and update the installed copy together.

The wrapper requires a clean checkout at the target commit. It resolves immutable
SHA endpoints, previews before the first review, uses configured provider/model,
and preserves medium effort, concurrency 3, timeout 4. It never accepts
`--provider` or `--model`. The default per-run token budget is 5,000,000 (including
cache-read tokens), shared with grouped recovery; budget
exhaustion is incomplete review, **not** acceptance. Increase a per-call budget
within the remaining task allowance only after inspecting coverage and cost.
The [task allowance](slice-review-allowance.md) additionally limits the cumulative
spend across those invocations: 5,000,000 reported tokens and 20 active review
minutes by default. Keep the same ignored allowance file across fixes and use
`--allowance FILE` to share it across worktrees. Creation-only `--task-budget`
and `--task-minutes` configure that allowance; `--budget` still bounds each call.
No-progress continuations and exhausted allowances stop before more dispatch.
Unknown usage spends the reservation, and ambiguous pending calls never replay
automatically. These spending controls do not certify review acceptance.
Successful previews return exit code **2**, not the clean-review acceptance code
0; incomplete review/findings return 1. Do not use preview as a CI approval gate.

Resume with the printed wrapper report path, not the raw OCR JSON:

Pass `--resume` followed by the `reportPath` printed by your first run.
Resume requires unchanged source fingerprint and range and
never combines `--preview` with `--resume`. Finish unfinished review before editing
if practical, fix all verified findings together, and review the new fix range.
Never blindly restart the entire slice to recover one timeout.
Treat all related verified findings as one fix batch on the same card. Test and
commit the batch, then review its fix range once; avoid per-comment review rounds
and an automatic duplicate review of already covered original source. A changed
integration candidate still requires its combined review.

Failed/partial OCR reports may contain `comments: null`. The wrapper retains
their validated session, token totals, coverage counts, failure classifications,
and failed-tool count so the same report can be resumed normally. Null comments
are never clean evidence, even when OCR otherwise claims completion. A nonzero
OCR exit stays failed; malformed evidence or a different committed range cannot
provide a resumable session. Original reports are never overwritten on resume.

The shared wrapper prepends source-only retrieval guidance to review context:
ignored `node_modules`/`dist` files are unavailable through Git-backed file reads.
This guidance does not guarantee reviewer compliance or waive tool failures.
For pinned Workflow dependency context, Lantern's configured read-only
[`lantern_read_dependency_source` tool](development-dependency-review.md) supplies
bounded installed-source windows with version/hash provenance; name it in the
supplied requirements brief when that context is needed. It is not Git review
coverage and cannot close an incomplete report by itself.
The combined supplied brief and guidance must fit the 8000-character limit.
The wrapper records that effective background and its digest. On resume, omitting
`--background-file` inherits the recorded context; supplying a file must reproduce
it exactly. Changed or absent context refuses before dispatch, even when source is
unchanged. Legacy reports without context require explicit grouped recovery rather
than pretending their native sessions used a newly supplied brief. Keep secrets out
of briefs: their text is retained in private artifacts.

Acceptance requires terminal completion, exact selected item identities and
fingerprints covered once by completed/reused items, no failures/waivers/tool
failures, and no findings. Zero selected files is `not_reviewed`, not clean.
Excluded tests/docs require local inspection. Unexpected/malformed OCR output,
nonzero process exit, changed source and missing fields all fail closed. Raw OCR
artifacts may contain private source; keep them local and owner-only.

See [local OCR repair](ocr-local-repair.md) for the thinking-gateway replay fix,
upstream contribution, and the distinction between context and total-token limits.

## Configure memory and reviewer context

After a Node upgrade, check the named OCR launchers before a costly review. They
must resolve `node` through the review process's PATH, not a Homebrew Cellar
version that an upgrade removes. `--check` reports configuration drift; `--apply`
repairs only the owned settings with backups. A successful configuration check
does not prove an MCP server initialized: inspect startup warnings too. If a
fresh graph client cannot connect, retain that limitation, use tracked-source
fallback, and do not kill other clients or repeat zero-progress reviews.

Keep blocked acceptance visible: the implementation card is the umbrella and
review/correction cards are children, not additional delivered features. Record
the exact report, completed coverage and next recovery action. Batch verified
corrections in a separate worktree when preserving pinned review input would
otherwise stop useful work. Review the final integrated range, then run stable
full gates once; do not claim an incomplete historical review as accepted.

```sh
node scripts/configure-development-tools.mjs --check
node scripts/configure-development-tools.mjs --apply
```

This is an explicit user-machine operation. It preserves credentials and OCR
provider/model, creates owner-only recoverable backups, updates only Lantern's
Hindsight bank and named OCR MCP servers, and writes each config atomically.
Existing configured tools are retained. Restart the coding session for Hindsight
settings to take effect. Lantern uses page retrieval, concise extraction and
bounded recent full-diff ingestion (50 commits), plus a focused development-recipes
page. Do not backfill the entire repository or refresh every page on each turn.

Install and smoke-test the [read-only reviewer toolset](development-review-tools.md)
before relying on its configured entries. It adds checkout-scoped Serena,
CodeGraph and documentation retrieval, while Lantern-specific history,
graph and dependency tools expose no capabilities outside Lantern's Git identity.

The OCR graph bridge advertises only Lantern-scoped read tools; graph writes, other
projects, outside paths and foreign qualified symbols are refused. Verify its
startup and graph coverage before relying on it. A configured MCP entry is not
proof that the server connected; OCR can otherwise fall back to its file tools.

```sh
codebase-memory-mcp cli index_status --project Users-roman-projects-lantern
codebase-memory-mcp cli index_repository --repo-path /Users/roman/projects/lantern
```

Refresh after merges and when touched-path coverage is stale. On October 10,
normal CLI refresh on host 0.11.0 succeeded without restarting or terminating
other clients. A fresh read-only bridge checked all 27 D06 changed paths with
`best_effort_current`, no omissions. This supersedes the earlier coordination
blocker, not the remaining whole-repository parse gaps.

If a session's MCP transport is closed, try a fresh CLI/bridge connection first.
Restricted shells may block the tool's normal private-cache coordination; obtain
the appropriate execution permission rather than relaxing cache protection.
Do not kill other sessions or assume every transport recovered because one fresh
client works. See [graph activation proof](development-graph-activation.md).

## Benchmark before enabling optimizations

```sh
node scripts/benchmark-vitest.mjs --profile pure --runs 2 --compare-isolation
node scripts/benchmark-vitest.mjs --profile http --runs 2
node scripts/benchmark-vitest.mjs --profile vcr --runs 2
```

Benchmarks require non-empty, fully passed Vitest JSON reports. Counts and test
identity digests must match across every trial; missing reports, skips, failures,
invalid timings, or changed source fingerprints invalidate all medians. Comparison
order alternates each round to reduce warm-cache ordering bias (not eliminate it).
Private per-trial reports/logs live under `.lantern-dev/benchmark-trial-*`.

Isolation comparison is restricted to pure suites; HTTP and VCR remain isolated.
All four database URL variables, integration flags, and `LANTERN_VCR_RECORD` are
removed from child environments, so VCR remains replay-only. Benchmarks never
alter configuration and always report `acceptance: false`; the production test
gate retains isolation and original coverage thresholds. Use `--output FILE`
to retain a summary (existing files are never overwritten). A passed measurement
is not evidence that an optimization is safe or that a feature is accepted.

## Execution ledger and evidence

| Item                           | Owner   | Acceptance and test oracle                                                                                                                                          | State                                           |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| D01 review/phase tooling       | Primary | Fake process exits, malformed/incomplete coverage, exact fixed ranges, resume/no provider override; actual OCR on this committed change                             | Implemented and tested; final fix review clean  |
| D02 context/recipes/MCP        | Primary | Changed/untracked inputs, dependent closure, read-only/cross-project refusals, config preservation/idempotency; graph refresh succeeds only with coordinated daemon | Implemented; refresh blocked by existing daemon |
| D03 caching/benchmarks/harness | Primary | Real local cache misses/hits and source invalidation, independent trial medians/refusals, unchanged publisher behavior in unit and PostgreSQL paths                 | Implemented and tested                          |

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

## Final validation and remaining work

On fixed snapshot `40ab746`, the default uncached quality gate passed in 285.8s:
3,838 tests, 89 explicitly skipped cases, 23 strict VCR tests, and 85.18% function
coverage. Formatting, lint, typechecks, Knip and shell syntax checks passed.
The production build passed in 102.2s with explicit disposable database and CMS
configuration. The publisher PostgreSQL suite independently passed all 46 cases
in 7.5s. Review changes added anchored shared lint selection, retained stale/unknown
graph status even when coverage is truncated, explicit JS parser configuration,
structured graph commands and platform-aware path guards.

OCR covered all 15 first-fix items through unchanged-input resume, with zero tool
failures; its findings were verified and addressed. Review of `21315b9..40ab746`
completed all seven selected source files with zero findings or tool failures.
Tests/docs were inspected locally. Original failed-tool and budget-exhausted
reports remain non-clean evidence, not retroactively successful reviews.

Limits and follow-ups:

- OCR remains expensive: the last seven-file fix review took 244.6s and reported
  827,904 total tokens, including 688,000 cache-read tokens. Resume avoided
  repeating completed files but did not establish a token-cost improvement.
  These are provider-reported usage metrics, not billed-token totals. Use narrow
  owned slices and inspect phase reports before claiming overall savings.
- The original graph proof used an October 3 index missing these scripts. D07
  recovered indexing through the normal CLI and verified fresh-client coverage.
  The current session's old MCP transport may still need a new session; use the
  fresh read-only bridge or CLI and verify each relied-on path. No other coding
  sessions were terminated. This proves retrieval capability, not OCR savings.
- Start a new coding session to activate the updated Hindsight bank settings.
  The tool configurator preserves existing provider/model/credential settings.
- An earlier broad PostgreSQL run exposed eight failures that persisted in a
  serialized nine-file diagnostic run (114 cases passed, one skipped). The
  original D01-D03 slice did not change those source/tests. Failures included
  expired historical evidence fixtures, a stale lifecycle exposure-shape
  expectation, and a Mnemon edge foreign-key failure. Do not describe these as
  merely parallel bootstrap races or claim every integration suite is green.
  D04 corrected the fixtures/contracts in growthbook-experiment-store, app-market-collection,
  apptweak-keyword-metrics, ga4-collection, market-claim, lifecycle-engagement,
  lifecycle-measurement and mnemon-backend integration suites without relaxing
  freshness or authorization. Its isolated snapshot passed 506 SQL-enabled
  cases across 71 guarded files with no skips, but its correction review failed.
  See [validation workflow](development-validation.md) and
  [integration acceptance](development-integration.md). Until the combined
  current-master review and serialized gates pass, those earlier results are
  historical evidence, not acceptance of this integrated checkout.

The eight failures above were reproduced and corrected in D04. A new serialized
run passed all 506 cases across 71 discovered guarded suites, including actual
database-lock contention and restricted-role Mnemon tenant isolation. See
[D04 validation](development-validation.md) for causes, commands and refusals.
The full D04 build/SQL/quality gate passed on `6172f7e`; fix-range OCR timed out
twice, with tool failures on the bounded resume. [D04 evidence and blocker](development-validation.md#current-verification-and-review-blocker)
records the exact private artifacts. Acceptance remains false, and the slice is
not merged. Earlier failed reports remain historical evidence, not successful runs.

Reports/logs are private ignored artifacts in the dedicated
`.worktrees/development-efficiency/.lantern-dev/` checkout. The final quality,
build, publisher PostgreSQL and clean-review reports respectively use directories
`validation-0836c546-d04a-4fa1-8931-2eca499b37a9`,
`validation-62506806-2dab-4706-b533-7f60002fb1ba`,
`validation-ec776761-4d44-4d28-b41e-a798f003d1f9`, and
`review-3f255248-7971-4f88-b1ee-05cf6b828fb8`. Failed serialized diagnostic evidence
is retained in `validation-eb6ef7f7-8595-4f5f-9add-d971453e94d5`.
Concurrent deployment commits on master were not part of this fixed-snapshot
validation. Approximate product completion remains about 83%: this initiative
improves development infrastructure, not autonomous business capabilities.
