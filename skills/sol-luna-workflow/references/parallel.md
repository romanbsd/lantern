# Parallel Luna workers in Git worktrees

Use native [Git worktrees](https://git-scm.com/docs/git-worktree), one branch and
checkout per bounded implementation task. Sol remains the planner, architect and
integrator. This is a supported execution path; choose concurrency based on
independence, memory/tool limits and expected value. Start with two independent
workers when useful, increase only when their scopes and resources remain isolated.

## Prepare the dependency graph

Sol writes the spec and adverse cases, then creates a parent card plus ready child
cards for independent slices. Land versioned shared contracts/schema and package
exports before dependent workers branch from the common accepted base. Overlapping
service seams, shared lockfile/dependency changes and API changes require ordering
or a single owner; a separate directory alone does not make tasks independent.

Sol claims the parent. Assign each child to a unique worker session (use
`kanban-md agent-name`), read it, verify actual dependency ids, then claim the child
through the locked wrapper and move it to in-progress. Worker and supervisor must
never compete for one claim. Each worker renews its own child lease at least every
30 minutes and before/after long gates; Sol checks ownership before integration.
The parent card records fan-out, branch/base/worktree mappings and next actions;
the shared board remains the only mutable task authority.

## Provision a worker

The primary repository must ignore `.worktrees/` and `.lantern-dev/`. Add those
deliberately to its normal local/project ignore policy before provisioning. Do
not blindly rewrite a project's ignore files. The helper requires a fresh
in-progress claim on the canonical board and an explicit full commit SHA:

```sh
node <skill>/scripts/worktrees.mjs create <primary-profile> <child-id> <worker-session> <full-base-SHA>
node <skill>/scripts/worktrees.mjs list <primary-profile>
node <skill>/scripts/worktrees.mjs inspect <primary-profile> <worker-path>
```

Provisioning creates `workflow/<child-id>-<session>` at
`<primary-root>/.worktrees/sol-luna/<child-id>-<session>`. It writes an owner-only
worker profile at `<worker-path>/.lantern-dev/workflow-profile.json`: same project,
canonical board, model selections and check recipes, with the worker's own
repositoryRoot. Provisioning evidence remains under the primary
`.lantern-dev/workers/`. No secrets, branch reset, force flag, merge or cleanup is
introduced. Existing paths/branches, wrong/expired claims and scope mismatches
refuse; after an ambiguous outcome inspect Git and the retained evidence rather
than retrying or deleting work. A leftover provisioning lock requires inspection.

Listing reports each record independently: `present` includes live HEAD/dirty
state; `removed` retains validated history with null live values; `invalid`
includes only the manifest path and failure code. Retained or malformed records
must not hide healthy workers. Inspecting a removed checkout reports its validated
history; an invalid requested manifest still refuses. These statuses describe
local Git evidence, not board completion or acceptance.

Use the **installed** skill's absolute helper path when the worktree's base does
not yet contain this tooling. In the worker checkout, run doctor against the
generated profile, not the primary's tracked profile. The helper intentionally
requires its configured repository root to match cwd.

## Spawn and isolate

Spawn a fresh default GPT-6-Luna high worker per child; give its exact worktree
path, branch, base SHA, generated profile, claim/session, spec sections, owned
files, known graph coverage and focused checks in the brief. Every shell command
and editor operation must target that worktree. Native permission limits remain
those of the parent; worktree discipline does not create an authorization boundary.

Install/build dependencies separately per worktree using the project's maintained
package manager and normal frozen install. Package-manager download stores may
be shared; mutable `node_modules`, `dist`, generated outputs and build caches must
not point into another active checkout. Do not blindly copy `.env` or credentials.
Each worker receives only the environment needed by authorized checks.
Configure graph/memory/project tools for the actual worker checkout and verify
coverage there. A primary-checkout graph verdict cannot certify changed worker
source. If the project's required OCR preflight cannot verify the worktree,
repair that tooling or hand off the blocker; never bypass it.

Run isolated unit checks in parallel when safe. Serialize shared PostgreSQL
migration/bootstrap and fixture ownership, ports, provider budgets and other
global gates. Use unique disposable fixtures when true isolation is supported.
Do not run parallel final validation against a single fixture without its normal
ownership locks. A worker cannot waive OCR to avoid resource contention.

## Review and serial integration

Each worker commits only its slice after focused checks, completes the required
original/fix-range OCR (or delegates that to Sol with the checkout held stable),
and hands its child card to review with the exact branch/SHA, reports and limits.
Sol verifies the claim, diff, all findings/dispositions and acceptance evidence.
Keep branches/worktrees until accepted integration is recorded.

Integrate accepted branches **one at a time**, in dependency order, into a clean
integration checkout within the user's authority. Use ordinary Git merge or
cherry-pick with explicit branch/SHA; never force-reset a worker or blindly
rebase all branches. If conflicts appear, preserve all commits, inspect the
behavioral intent from both specs, resolve with Sol, test and OCR the committed
resolution. An unchanged worker review is evidence for that worker's range only;
it does not prove the combined result.

Run final integrated OCR through the project wrapper and the full combined
acceptance/build checks on the fixed integration SHA. Shared behavior needs
integration assertions even if both workers passed independently. Failed/partial
OCR or unrun gates keeps the parent open. Closing children never automatically
closes the parent outcome. Release only owned claims using the board protocol.

Remove a worktree only after its branch is reachable from the accepted integration
head, the worktree is clean, and handoff/accounting/review records are retained.
Inspect `git status` and `git merge-base --is-ancestor <worker-head>
<integration-head>` before ordinary `git worktree remove <path>`. Do not use
`--force` or delete branches automatically; uncertain/divergent work is preserved.

## Parallel accounting

Keep the run ledger in the coordinator checkout. Sol records one implementation
attempt per worker/child with actual reported start/end times and usage source.
Workers report metrics in their handoff; they do not write a ledger outside their
profile's repository scope. The ledger allows overlapping phase intervals, so
summed implementation effort can exceed task wall time without double-counting
the wall clock. Track per-child OCR rounds with distinct round ids and resumed
attempts under the same round. Do not import the same cumulative usage twice.
