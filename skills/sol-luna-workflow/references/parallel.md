# Parallel Luna workers in Git worktrees

Examples use `.sol-luna`; substitute `profile.paths.artifactsDir` when configured differently. All helpers resolve the configured path.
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

The primary repository must ignore `.worktrees/` and its configured artifact directory
(`.sol-luna/` in these examples). Add those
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
worker profile at `<worker-path>/.sol-luna/workflow-profile.json`: same project,
canonical board, model selections and check recipes, with the worker's own
repositoryRoot. Provisioning evidence remains under the primary
`.sol-luna/workers/`. No secrets, branch reset, force flag, merge or cleanup is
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
Respect the repository's dependency-build policy during that install. Avoid
blanket `--ignore-scripts` when a pinned source dependency requires an approved
preparation/build step. If package exports are missing, verify its complete
runtime and declaration output before attributing downstream type errors to
product code. Rebuild from the pinned source/configuration within the isolated
checkout; do not substitute hand-written declarations or another checkout's
mutable build output.

Before canonical validation, inspect the project's build entrypoint for required
Git submodules. Verify each required path is populated at the Gitlink commit
recorded in that checkout. Initialize only those paths at their pins, without
following branch heads. A successful package install does not populate missing
submodules.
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

## Cleanup before closure

Sol owns cleanup after accepted integration, for single-worker and parallel work.
Complete it before marking the relevant card done and releasing its claim. Under
the user's authorized local development scope, remove eligible worktrees and
merged local branches without asking again solely because integration finished.
Inventory the resources belonging to this task; do not sweep unrelated work.

1. From a retained checkout, verify the accepted integration SHA and current
   branch/worktree HEADs. Recheck board ownership, active sessions, pending review
   or validation, and dependent work before deletion. Preserve resources still
   needed by another task or agent, even if their commits are already integrated.
2. Retain handoff, accounting, OCR, validation and provisioning records outside
   disposable worktrees. Inspect ignored files as well as tracked/untracked
   changes: clean Git status does not protect ignored evidence, local runtime
   data or configuration. Preserve non-reproducible files in a project-local
   private archive, verify it is readable, and record its location before removal.
   Reproducible dependencies/build caches may be discarded. Keep durable worker
   manifests so list/inspect can report removed checkouts.
3. Require clean tracked/untracked state, including initialized submodules, and
   verify `git merge-base --is-ancestor <worker-head> <integration-head>` succeeds.
   Recheck immediately before mutation. Task status, matching commit subjects,
   or a partial patch match is insufficient. Cherry-picked, squashed, divergent
   or ambiguous history requires explicit integration verification; otherwise
   retain it with the exact gap recorded.
4. Run ordinary `git worktree remove <path>`, then `git branch -d <branch>` from
   the accepted target checkout when the branch is no longer checked out or
   needed elsewhere. Never delete the target/current checkout or remote branches.
   Do not use blanket `--force`, `git branch -D`, or recursive filesystem deletion
   to bypass refusals. Submodule or filesystem refusals require diagnosis and
   preservation of local data/metadata before a safe retry; if unresolved,
   retain the resource and record the blocker. After an ambiguous failure inspect
   both the directory and Git registration before retrying. Prune metadata only
   for confirmed absent, no-longer-needed worktrees.
5. Verify removed paths/refs are absent and retained checkout HEADs and unrelated
   changes are preserved. Record removed paths/branches, accepted integration SHA,
   and retained evidence locations on the card. For every resource kept, record
   its concrete reason, owner and next action. If cleanup fails, hand off that
   blocker rather than claiming cleanup completed. Never silently accumulate
   completed worktrees or delete dirty/divergent work merely to finish closure.

## Parallel accounting

Keep the run ledger in the coordinator checkout. Sol records one implementation
attempt per worker/child with actual reported start/end times and usage source.
Workers report metrics in their handoff; they do not write a ledger outside their
profile's repository scope. The ledger allows overlapping phase intervals, so
summed implementation effort can exceed task wall time without double-counting
the wall clock. Track per-child OCR rounds with distinct round ids and resumed
attempts under the same round. Do not import the same cumulative usage twice.
