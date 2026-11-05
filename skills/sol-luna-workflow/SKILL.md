---
name: sol-luna-workflow
description: Plan and deliver software with GPT-6.1-Sol supervising bounded GPT-6-Luna workers, kanban-md claims, TypeSafe Jev routing advice, and mandatory OpenCodeReview. Use when asked to apply this development workflow across a project or feature.
---

Use GPT-6.1-Sol as supervisor. If this session uses another model, explain that
the user must select Sol or launch `codex -m gpt-6.1-sol` in the target repository;
do not claim to switch the current model through instructions. Native Codex
authentication is used; this workflow makes no direct OpenAI API calls.

Read [the operating procedure](references/procedure.md) before starting. Helpers
and templates live beside this skill; resolve paths from the loaded skill's actual
directory. Run `node <skill>/scripts/workflow.mjs doctor <profile.json>` first.
For initial setup and another project, read [setup](references/setup.md).
For every substantive slice, follow [accounting and learning](references/accounting.md).
Start with `accounting.mjs begin <profile> <taskId> <absolute-runDir> <estimate.json>`;
it starts `planning-1`. Import every OCR attempt with
`accounting.mjs import-review <profile> <runDir> <roundId> <attemptId> <wrapper-report.json>`.
Resuming unchanged input keeps `roundId` and uses a new `attemptId`. Record
available usage and use verified findings to improve the next spec. Keep
ceremony proportional: an easy change needs a short estimate, not speculative
instrumentation.

Use the project's canonical acceptance entrypoint and recipes from its workflow
profile. Follow its explicit batching and primary review policy; reuse verified
unchanged-input checks instead of repeating child and parent acceptance. Focused
or handoff receipts have `acceptance:false`; integration and cleanup remain
separate project exits. Profile v2 explicitly owns artifact and board lock paths.
New profiles use the neutral paths in the example; preserve an existing board's
shared lock filename when configuring it.

For native builds, resumable checks, exact delegate proof verification and
machine-generated handoff receipts, read [verification](references/verification.md).
Use a production router/shell for modal and navigation acceptance. Across clients,
freeze shared fixtures for defaults, nullability, threshold edges and cache
versions before implementation; one client's passing tests do not verify parity.

The user authorizes Sol to delegate implementation to **GPT-6-Luna** through this
workflow. Spawn with fresh context (`fork_turns="none"`), `agent_type="default"`,
`model="gpt-6-luna"`, `reasoning_effort="high"`. Use the client's equivalent
explicit model controls when its schema differs. Never use a role pinned to a
different model. If the client rejects Luna or cannot select its model, surface
the blocker instead of silently substituting or inheriting Sol. Confirm the
returned agent configuration when the client exposes it. Run independent bounded
tasks concurrently in separate Git worktrees and branches, one claimed child card
per worker. Follow [parallel worktrees](references/parallel.md) for provisioning,
dependency sequencing, accounting and serial integration. Shared-contract or
dependent work must land first. Permissions come from the parent environment.

Sol researches existing tools before code, writes/refines the spec and adverse
cases, claims ready board work, and sends each worker a bounded
[handoff](assets/worker-brief.md). Sol retains its parent/card coordination claim;
parallel workers claim and renew their own child cards. A single worker delegated
inside one card may operate under Sol's recorded claim. Renew claims at least
every 30 minutes. Workers report changed files, checks and gaps; Sol verifies
review and integration exits before child or parent closure. Follow project
instructions over these generic defaults.

Jev supplies **advice** about readiness, splitting, recovery and review escalation.
Use only an explicitly prepared, sanitized, project-scoped summary. Run
`node <skill>/scripts/workflow.mjs decide <profile> <state.json> <new-receipt.json>`.
Review-phase decisions write a local `skipped` receipt routed to `sol_review`,
without a Jev call or API key. Exit 0 can mean this deterministic local route;
it never means OCR acceptance. Treat exit 2 as escalation to Sol. The helper never starts workers or approves
anything. Inspect advice and freshness; record Sol's actual decision and evidence
reference on the card. Missing credentials/service, uncertainty or bad output must
never become permission to skip checks. No confidence value proves correctness.

**OpenCodeReview is mandatory for each committed implementation slice and every
fix range.** Run the project's fixed-range wrapper, inspect exact coverage and
findings, verify findings against source, fix and test, then review the committed
fixes. Resume incomplete reviews on unchanged input before editing when practical.
Use the project's chosen primary lane; explicit `reviewMode:primary` authority
permits direct independent host-selected Luna review without a paid native first
attempt. Native remains the default for projects without that policy. Never waive failures or substitute
Jev/Sol approval for review evidence. For an incomplete native review, prefer
unchanged-input resume to reuse completed native items; use bounded native groups
when they are likely to progress. Sol may use the separately user-authorized Luna
delegate lane when actual native reports/attempts show a bottleneck; do not repeat
zero-progress calls just to exhaust recovery.
Follow the [delegate lane in the
OpenCodeReview skill](../opencodereview/SKILL.md#user-authorized-luna-delegate-lane).
Sol records the existing instruction in a separate range-bound authorization
file; do not ask again when that authority already covers the review. Keep
native reports/findings intact, require exact full-range selected coverage and
excluded-file inspection, and record the host-selected reviewer honestly.
Treat native comments as hypotheses: require `nativeCommentDispositions` with
exactly one source-backed receipt per raw comment across all groups. Fix
actionable findings from either lane. A clean delegate proof can satisfy
the authorized delegate review gate while native findings remain unchanged.
Inspect excluded tests/docs locally. Final required checks and integration must
also pass before marking done. The board tracks implementation, review,
validation, blockers and handoffs; it does not grant live-action authority.

After accepted integration, Sol must complete [worktree and branch cleanup](references/parallel.md#cleanup-before-closure)
before closure: retain evidence outside disposable checkouts, remove eligible
worktrees and merged local branches, and record the result. Retain active, dirty,
divergent or otherwise unsafe resources with a concrete reason and next action;
do not silently leave cleanup for a later session. This applies to single-worker
and parallel work alike.
