# Deferred Sol/Luna workflow improvements

Recorded 2026-10-18 at the user's request for possible later work. These are
proposals, not implemented features or authorization to start implementation.
The canonical kanban board owns mutable status and claims. This document keeps
rationale, scope and candidate acceptance cases; select and refine a bounded
slice before moving implementation to todo.

The user subsequently selected proposals 2 and 6; their bounded contract is
[frozen review endpoints and local review routing](sol-luna-endpoint-routing.md).
The other proposals remain deferred.

The existing [workflow](sol-luna-workflow.md) already provides Sol planning, Luna
workers, isolated worktrees, Jev advice, mandatory OCR, canonical acceptance and
[accounting shortcuts](sol-luna-accounting-simplification.md). Preserve those
boundaries and reuse their maintained helpers.

## Recommended order

| Order | Idea                                  | Expected effort                           | Main benefit                                                          |
| ----- | ------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------- |
| 1     | One machine-wide OCR slot             | Small, subject to process-lifetime checks | Prevent concurrent OCR invocations competing for provider resources   |
| 2     | Pin and verify review dispatch        | Small–medium                              | Prevent preview/review scope races and accidental review expansion    |
| 3     | Project-specific checkout preflight   | Small                                     | Find setup problems before paid review or expensive gates             |
| 4     | Safe versioned skill updates          | Medium                                    | Avoid manual copies and accidental overwriting of other agents' fixes |
| 5     | Demonstrate the planner learning loop | Small–medium                              | Turn recorded lessons into better specs and fewer repeat mistakes     |
| 6     | Phase-specific Jev advice             | Small                                     | Spend calls only where advice can change the next action              |
| 7     | Automatic delivery summaries          | Small                                     | Reuse receipts instead of manually assembling reports                 |
| 8     | Shared build/integration coordination | Medium                                    | Reduce contention and conflicting primary-branch mutations            |

Effort labels are preliminary judgments, not time estimates. OCR serialization is
the user's clarified priority: reduce overlap **in time** between OCR runs.
Implementation workers should remain able to work in parallel.

## 1. One machine-wide OCR slot

Add a single cooperative gate at the shared OCR execution boundary, covering
ordinary reviews, unchanged-input resumes and bounded-group recovery across all
projects and worktrees using this installation. Start with one running OCR
invocation per machine; other invocations wait without dispatching provider work.

Candidate mechanism on this Mac: existing `/usr/bin/lockf -k` and a persistent
`~/.codex/locks/opencodereview.lock`. Create its directory when explicitly setting
up the feature. Never delete the lock file or continue unlocked after a wait
failure. Reuse a verified equivalent on another OS rather than claiming this
Mac-specific command is portable. This is a cooperative local lock, not a
provider-wide or multi-machine limit; direct calls bypassing the gate are outside
its coverage. Do not claim FIFO fairness from an OS lock.

- Acquire once at the shared provider-execution boundary. Avoid deadlock from
  nested wrapper/group/resume acquisition.
- Hold the slot for the invocation's actual child-process lifetime. Verify signal,
  cancellation and orphan behavior; do not assume the outer wrapper exiting
  proves OCR descendants stopped. Never kill another agent's review.
- Preserve completed output, settled usage and partial review evidence on failure.
  Waiting cancellation must not launch provider work afterward.
- Record `queuedAt`, `startedAt`, `finishedAt`, queue wait and execution duration
  separately. A wait timeout means no review started and grants no acceptance.
- Keep the existing internal OCR concurrency separate: one OCR invocation may
  still run its three internal reviewers. Change that limit only after measuring
  contention. No daemon or scheduling service is proposed initially.
- Existing runs started outside the gate must finish before claiming that all
  invocations are serialized; adoption must not silently cancel them.

Candidate checks: two real invocations from different worktrees cannot overlap;
waiting invokes no provider; normal exit/failure releases the slot; cancellation
and abrupt parent death do not silently allow overlapping surviving children;
review, resume and grouped recovery all use the same gate exactly once.

## 2. Pin and verify review dispatch

Extend the existing review wrapper rather than creating another review engine.
Capture base/head SHAs and requirements context before waiting for the OCR slot.
Use the same explicit endpoints for preview and execution in a clean isolated
coordinator. After acquiring the slot, recheck checkout HEAD, source fingerprint
and preview selection before provider dispatch. Refuse changed inputs; do not
silently adopt a newer primary HEAD. Preserve unchanged-input resume semantics.

Automatically pass completed wrapper evidence to the existing accounting
importer. Unknown, partial, failed or stale evidence must never become a clean
review. Do not add cross-range review caching as part of this small change.

Motivation: during task113 a concurrent primary merge landed between preview and
actual range resolution, broadening a four-file preview to fifteen selected
files. The cancelled invocation reported 5,431,055 tokens. Its evidence and usage
were retained separately; those counts include cache reads and are not invoices.

Candidate checks: moving HEAD while queued refuses before spend; matching frozen
input runs; preview/review selected identities agree; incomplete reviews resume
without restarting already completed work; automatic telemetry cannot waive gates.

## 3. Project-specific checkout preflight

Use project-declared preparation/check recipes to verify pinned submodules,
prepared dependency exports, expected toolchain and required build tools before
paid review. Report precise existing repair commands. Keep local prerequisite
checks distinct from service authentication, network availability and acceptance.

Lantern examples from task113: a lifecycle-disabled install left the pinned
Mnemon package without dist exports; a later plain install did not repair it,
while frozen offline forced preparation did. The isolated checkout also needed
its pinned app-market submodule and the existing
`scripts/build-app-market-mcp.sh`, which uses Lantern's owned dependency graph.
A separate vendor npm install was unnecessary. Do not make forced reinstall or
submodule network fetch an automatic default.

Candidate checks: each missing prerequisite produces a useful refusal before
provider work; valid prepared checkouts pass; no shared mutable node_modules or
dist links are introduced; the probe cannot be mistaken for full acceptance.

## 4. Safe versioned skill updates

Extend the existing installer with an explicit update preview and accepted-source
manifest/checksums. Detect unknown local edits before replacing anything; retain
backups and a receipt. Stage and verify the intended update, serialize concurrent
installers, preserve unrelated files, and define interrupted-update recovery.
Require a reviewed source version. No unattended update service is proposed.

Motivation: task113 needed a one-off five-file updater to preserve another agent's
helper/procedure changes. Candidate cases include fresh install, unchanged retry,
known-version update, local-edit refusal, concurrent update and partial failure.

## 5. Demonstrate the planner learning loop

Before declaring a spec ready, retrieve a few relevant verified lessons and turn
them into concrete constraints, examples or acceptance cases in the worker brief.
Link the evidence and later record whether the same cause recurred. Distinguish
spec gaps, implementation mistakes, missing context, tooling and test gaps; do not
attribute supervisor coordination/setup errors to Luna.

Keep stable enforceable constraints in AGENTS.md, evidence/rationale in Hindsight,
and tentative planning heuristics or a compact linked index in planner memory.
Avoid copying the same narrative into every destination. Retire contradicted
heuristics additively. Start with a small sample of accepted slices and measure
rework/recurrence; do not build a separate evaluation platform first.

## 6. Phase-specific Jev advice

Ask only judgments useful for the current phase. The inspected helper asks all
four questions for every phase, while review routing always returns Sol review.
Avoid a paid call where the next action is already deterministic. Preserve
advisory authority, sanitized project scope and conservative fallback to Sol.

Compare advice, Sol's actual disposition and subsequent evidence before changing
confidence thresholds. No model probability may authorize completion or replace
OCR, deterministic checks or user authority.

## 7. Automatic delivery summaries

Generate a concise report from existing accounting, OCR and validation receipts:
expected versus observed time; queue versus execution time; first-pass outcomes;
review rounds and confirmed/declined findings by severity; rework causes; and
available usage with explicit missing coverage. Keep finding occurrences distinct
from unique defects. Keep cache semantics intact and do not invent dollar costs.

The task113 measured window was 65.18 minutes, including 30.63 recorded review
minutes; earlier intake was unmeasured. Successful full gates took 8.14 minutes;
setup failures/diagnosis are separate evidence. Native Sol/Luna token usage was
unavailable. A new report must retain those distinctions rather than aggregate
away uncertainty. Raw conversation-log parsing remains deferred until its benefit
justifies maintenance.

## 8. Shared build/integration coordination

Check overlapping worker ownership and dependencies before dispatch. Limit
expensive builds when measured CPU/memory contention warrants it, retaining
independent worktree dependencies and disposable fixture ownership. Consider a
cooperative repository integration lock for primary merges, plus SHA/fingerprint
checks for changes from actors outside that protocol.

Keep this distinct from the machine-wide OCR slot, board mutation lock and
existing validation/database locks: they guard different resources. Keep WIP
proportional to independent work and measure accepted throughput/rework rather
than worker count. A daemon, distributed queue, dashboard and broader scheduler
are deferred unless simpler measures prove insufficient.

## Evidence and next selection

Task113's local delivery/accounting report is retained under
`.lantern-dev/sol-luna-simplification/`; its source was integrated as `194c802`.
Those ignored artifacts may be absent from another checkout. Hindsight retains
rationale under `task113-review-range-isolation-preview-is-not-a-source-hold` and
`task113-accepted-workflow-accounting-producer-contracts-and-checkout-preparation`.

Start future scoping with proposal 1. It can ship independently; proposal 2 is the
natural companion if it remains bounded. Every implementation still requires
its committed-range OCR and project acceptance. Recording these ideas does not
start any runtime changes or relax the current development gates.
