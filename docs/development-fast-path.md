# Fast task verification and batch acceptance

The October 20 pilot replaces per-task full validation and routine native-then-Luna
review with focused task checks, one selected review lane, and periodic full
acceptance. Product authorization, isolation, accounting and deployment rules
remain enforced. The local board remains the task authority.

## Start a task

For a task with about 15 minutes of implementation, spend at most three minutes
on initial research/planning, freeze one outcome and exact owned paths, and keep
adjacent improvements in a handoff note. Prefer one card and direct implementation
when delegation would take longer; retain independent review. Name a concrete
blocker before expanding scope. New workflow infrastructure is a separate task.

Sol writes `.lantern-dev/task.json` from the bounded brief **before edits**:

```json
{
  "schemaVersion": 1,
  "kind": "development-task",
  "taskId": "<canonical-card-id>",
  "base": "<full-base-commit>",
  "ownedPaths": [
    "packages/adapters/src/example.ts",
    "packages/adapters/test/example.test.ts"
  ],
  "tests": ["packages/adapters/test/example.test.ts"],
  "risk": "routine",
  "reviewLane": "luna"
}
```

Paths are exact, not globs. Scope includes deleted paths and both sides of a
rename. The routine review boundary is six production files and 500 changed
production lines; larger coherent changes require a `reviewPlan` with `reason`,
`maxProductionFiles` (1–50), and `maxChangedLines` (1–20000). Sol specifies this
before dispatch, rather than silently expanding a small task. Tests/docs are
still inspected; they are not a way to hide production changes. Runtime changes
require explicit behavior tests. Use a single delivery card for a cohesive change;
child cards can hand off technical readiness without repeating final acceptance.

Check `pnpm dev:batch status` before new work. Stop new integration when `due` is
true. Keep at most two independent implementation workers and one integration
batch; sequence shared interfaces before consumers. The native OCR slot tracked
by task182 is separate work and is not duplicated here.

## Check, commit, review once

```sh
pnpm dev:task scope --manifest .lantern-dev/task.json
pnpm dev:task check --manifest .lantern-dev/task.json
```

The entrypoint checks owned scope, disk headroom, the required submodule pin and
prepared dependency entrypoints before measured static/focused checks. It runs
explicit Vitest/Node files, rejects zero/skipped/failed test evidence, checks unused
exports for changed package source, and records phase logs/timing. Failed checks
cannot grant a review preflight. Source changes invalidate the receipt. A commit
with identical source can reuse precommit checks; changed source needs affected
checks again. `task-check.lock/owner.json` identifies the owner; inspect it and
confirm its processes stopped before manually removing a stale lock.

The latest preflight is `.lantern-dev/task-preflight.json`. Immutable per-run
reports remain beside their logs. Commit only the declared paths.

The default primary reviewer is one independent, explicitly host-selected
GPT-6-Luna. Write a separate, owner-only authorization JSON matching the existing
delegate contract: `schemaVersion:1`, `kind:"ocr-delegate-authorization"`,
`authority:"user"`, `reviewerModel:"gpt-6-luna"`, absolute `root`, full
`range:{base,head}`, current `inputSha256`, the user's applicable instruction and
`rationale`, plus **`reviewMode:"primary"`**. Put requirements in a separate
`.lantern-dev/task-review.md`, then:

```sh
pnpm dev:task review --manifest .lantern-dev/task.json \
  --preflight .lantern-dev/task-preflight.json \
  --authorization .lantern-dev/task-review-authorization.json \
  --background-file .lantern-dev/task-review.md
```

For Luna this prepares official preview/rules and a frozen request **without a
model call**. `status:review_required` is not review completion. Sol dispatches one
independent Luna reviewer, fixes source-backed findings together, and uses the
existing aggregate writer/verifier. Require exact selected coverage and excluded
inspection. Primary mode permits honestly empty native evidence/dispositions;
recovery mode still requires actual immutable native wrapper/raw provenance.
Existing native attempts/findings must never be hidden when switching lanes.

Choose `reviewLane:"native"` at intake when useful; the task review entrypoint
uses the configured provider/model with a 1M per-call token budget and eight-minute
cumulative active allowance. Exhaustion stays incomplete, never a clean result.
The native CLI wrapper requires the task scope/preflight and refuses an additional
native run when the task selected Luna. Shared legacy APIs remain available for
existing pinned recovery evidence. Do not run both lanes routinely.

Optional authorization `reviewLimits` declares bounded `maxMinutes`,
`maxRequests`, and `maxContextChars`; these are frozen planning limits, **not proof
that the host/native engine enforced request or context limits**. Sol uses an
eight-minute review target, narrow excerpts and specific dependency questions;
stop/replan on no progress. Native conversation compaction and built-in retrieval
caps require upstream engine support; MCP pagination alone does not implement
them. Do not raise budgets to compensate for repeated exploration.

## Admit focused evidence, then validate the batch

```sh
pnpm dev:task verify --manifest .lantern-dev/task.json \
  --preflight .lantern-dev/task-preflight.json \
  --review-report <aggregate-report> --delegate-authorization <copied-authorization>
pnpm dev:batch admit --receipt <task-verification-report>
pnpm dev:batch status
```

Task verification revalidates raw review evidence and current scope/source. It
always has `acceptance:false`. Admission requires a clean checkout at the exact
receipt head. One locked ledger in canonical `.lantern-dev/development-batch.json`
is shared across worktrees. Count ten tasks or 24 hours from first admission,
whichever comes first. The tenth admission makes validation due; an eleventh is
refused. Explicit high risk and detected contract/database/auth/policy/accounting/
execution/dependency/tooling changes make validation due immediately. Relevant
real-PostgreSQL tests must still accompany affected database behavior. A task
count never postpones migration/RLS/transaction safety tests or release gates.

Development-tool test entry files under `scripts/test/` and `skills/<skill>/tests/`,
and Markdown under `docs/`, root `AGENTS.md`/`README.md`, or skill instructions and
references, do not trigger full validation merely because of their paths. They
still need relevant focused checks and review. Test helpers, fixtures, configuration,
executable tooling and product safety paths keep their existing triggers; a test-like
filename elsewhere is not an exemption. Explicit `risk:"high"` always wins, and
any high-risk file in a mixed change makes the task high risk.

Use the ledger baseline and a clean full-range review for the final integration:

```sh
pnpm dev:batch validate --from <batch-baseline> --reason batch-acceptance \
  --review-report <current-full-range-review> \
  --delegate-authorization <copied-authorization>
```

This invokes canonical build → serial real PostgreSQL → quality once. It resets
the batch only on exact-source `acceptance:true`; failed, stale, missing or partial
proof blocks further admissions. Fix commits can be validated with fresh current
review; divergent history cannot reset the ledger. Full validation is required
before release/deployment even below the count/age thresholds.
When those three phases passed and the canonical runner failed only during final
strict review verification, pass `--resume-final-check <original-report>` to
`dev:batch validate`. It rechecks current strict review evidence and the original
phase logs without executing the gates again. Recovery receipts are additive and
explicitly mark phases as reused; they do not reset the batch unless the ordinary
full-validation checks still return exact-source `acceptance:true`.

Batching does not currently reuse arbitrary old review proofs across changed
dependencies. Prefer one review at a cohesive delivery boundary; the final combined
review remains conservative where interaction changes require it. Never call a
focused receipt full acceptance. Docs-only work uses formatting/link/example and
local excluded-file inspection under the existing proportional documentation
rule; do not manufacture a source review or a batch task receipt for it.

## Measure the pilot

For ten comparable tasks, record ready/queue/execution/blocked/integration time
separately using existing board/accounting receipts. Task check and full validation
phases record actual execution automatically; host reviewer queue/usage remains
unknown unless actually reported. Keep initial implementation and rework distinct.
Targets are under five minutes task checks, under eight minutes review, and under
30 minutes active delivery for a 15-minute implementation. Track batch failures,
confirmed/declined findings and escaped defects alongside speed. Do not interpret
cache-read tokens as full-price tokens or sum parallel phases into wall time.
