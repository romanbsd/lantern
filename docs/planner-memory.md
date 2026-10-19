# Planner lessons

Project scope: Lantern development tooling. This file holds planning heuristics,
not task status, product facts, permissions or acceptance evidence. Before reuse,
check that cited code/tests and the current task still match. Rationale belongs in
Hindsight; stable enforceable repository rules belong in AGENTS.md. Avoid copying
this project's concrete facts into another project's memory.

## Lesson format

- **Id / scope / observed date:** stable id and bounded applicability.
- **Evidence:** verified finding, source/test, task/spec and accepted fix commit.
- **Cause:** spec gap, implementation error, missing context, tooling or test gap.
- **Prevention:** exact clarification, example or adverse-case assertion the next
  spec/worker brief should include. Prefer assertions over more prose.
- **Confidence / freshness:** tentative or repeated, last source verification,
  conditions that invalidate it.
- **Destination / disposition:** keep here, promote stable rule to AGENTS.md, or
  record rationale in Hindsight; include actual applied artifact/page reference.
- **Evaluation / retirement:** next comparable task and recurrence evidence;
  retire if superseded, contradicted or no longer applicable.

## Initial lessons from the workflow helper exercise

### SLW-001 — test the full board command boundary

Observed 2026-10-18; applies to wrappers around commands with implicit discovery.
The first Luna implementation constructed the expected lock invocation but did
not append the canonical `--dir` to kanban-md. The spec already required explicit
scope; this was an implementation/test gap. Parent source review identified it.
See `board` in `skills/sol-luna-workflow/scripts/workflow.mjs` and the board argv
test in `skills/sol-luna-workflow/tests/workflow.test.mjs` for current evidence.

Next briefs should include an independently written **complete child argv**
expectation with explicit scope and hostile override refusal. Checking only the
lock utility/filename misses the downstream effect. Tentative, bounded lesson;
verify those tests before reuse. Existing AGENTS.md already requires explicit
board scope, so another duplicate rule would add no value. Evaluate on the next
command wrapper; retire if replaced by a shared, tested execution seam.

### SLW-002 — a typed choice must change routing

Observed 2026-10-18; applies to advisory closed-set decision consumers. The initial
consumer validated Jev answers but routed any confident planning result to Luna,
including `revise`, `split` and `replan`. Parent source review found this despite
passing initial tests. The cause was incomplete branch consumption tests.
See `routeFor` and the non-routine-choice tests in the same helper/test files.

Future specs should state the complete allowed worker predicate and one refusal
example per independently meaningful branch. This is more useful than requiring
typed validation alone. Keep as a tentative project planning heuristic; confirm
current source/tests before use, then measure recurrence on the next decision
consumer. The domain's general invariant that model fields must be consumed is
already in AGENTS.md; do not duplicate it. Rationale can go to Hindsight after
accepted review evidence is available.

### SLW-003 — isolate the negative test's intended condition

Observed 2026-10-18; applies to planning refusal tests. OCR identified two tests
that could pass for a different reason: the chosen-maximum fixture also had an
invalid probability sum, and a missing-script fixture used a PATH without Node.
Source verification confirmed both. See the maximum-choice and doctor regression
tests in `skills/sol-luna-workflow/tests/workflow.test.mjs`.

Future briefs should explicitly require valid unrelated preconditions and a
positive control for the dependency under test. Include both an expectation of
the intended refusal/state and an explanation of which earlier gates remain
satisfied. This repeated failure pattern informed the short negative-test rule
in AGENTS.md; the examples and rationale stay here/Hindsight. Verify current tests
before reuse and check recurrence on the next negative-case implementation.

### SLW-004 — test retained records after normal cleanup

Observed 2026-10-18; applies to developer tools that enumerate durable records
alongside removable Git resources. OCR found that removing a managed worktree
while retaining its required history made list/inspect abort, hiding healthy
workers. The creation-focused adverse matrix omitted the normal cleanup state.
See the lifecycle tests in `skills/sol-luna-workflow/tests/worktrees.test.mjs`.

Future specs should trace create, use, retire and retained-history reads. Include
one healthy resource beside a removed resource and a malformed record, asserting
independent results without accepting unvalidated metadata. Tentative lesson;
verify the schema and lifecycle assertions before reuse. Keep it scoped here and
in Hindsight rather than adding a repository-wide instruction for one helper.

### SLW-005 — inject failure at the actual write boundary

Observed 2026-10-18; applies to crash-recovery tests. The initial accounting test
constructed an orphan temp by hand and passed even if the writer regressed to
putting partial files inside the ledger. The corrected test interrupts an actual
event write; a disposable control confirmed it fails under the old placement.
See the SIGKILL case in `skills/sol-luna-workflow/tests/accounting.test.mjs`.

Future briefs should require a real failure at the boundary under test and an
independent assertion of the retained state. Constructed aftermath fixtures can
test readers but cannot alone prove the writer's recovery contract. Verify the
current failure injection/control before reuse; evaluate recurrence on the next
durable writer. The existing AGENTS.md production-path testing rule is sufficient.

### SLW-006 — check default SQL bindings as well as PostgreSQL behavior

Observed 2026-10-19; applies to changes that compose shared SQL fragments or
parameterized predicates. The task135 real PostgreSQL coverage passed while the
default DB unit run still found one stale bound-value expectation after the
current-evidence source predicate added parameters. The production query was
correct; the independent fixture had not been updated. See
`packages/db/src/current-model-evidence-source.ts` and the binding assertion in
`packages/db/test/evidence-hydration.test.ts`; the observed run is recorded in
`.lantern-dev/default-db-unit-f7.log`.

For shared SQL fragment or parameter changes, run the package's default unit
suite and inspect exact binding expectations alongside real PostgreSQL tests.
Do not treat database integration success as evidence that independent query
doubles still assert the intended argument order. Tentative and project-scoped;
verify the helper, assertion and task report before reuse. Keep here rather than
adding another repository-wide rule; evaluate on the next comparable SQL change.

### SLW-007 — verify dependency preparation before diagnosing source types

Observed 2026-10-20; applies to fresh isolated checkouts with source Git
dependencies. The task169 install used `--ignore-scripts` despite the pinned
Mnemon dependency being explicitly allowed in `pnpm-workspace.yaml`. Its missing
output, followed by an incomplete entrypoint-only declaration build, produced
`unknown` results and missing type narrowing in unchanged memory code. Rebuilding
all 26 source modules from commit `c0c48defa6f63ef3975081cd1723d0283dacea66`
and its exact official TypeScript configuration restored the full 104-file
runtime/declaration/map output. The server dependency build then passed, as did
94 related PostgreSQL tests after the approval fixes. No product casts or
hand-written declarations were needed.

Use the normal frozen install with the repository's approved build policy. If
an earlier suppressed install is cached, repeating install alone may do no work;
verify re-exported runtime and declaration modules, then perform the exact pinned
upstream build independently. The coordinator repeated that independent build
from source and compared every source file with the pinned Git object; evidence
is retained in `.lantern-dev/mnemon-independent-build/` of the integration
checkout pending accepted-evidence archival. Do not copy mutable output across
worktrees or patch consumers around incomplete vendor types. This is a tentative
planning lesson; final combined acceptance and archived evidence remain required.
