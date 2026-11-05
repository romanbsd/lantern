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

Sol researches tools, owns the specification, shared contracts, adverse cases,
parent claim and escalations, then sends a bounded [handoff](assets/worker-brief.md).
The implementing Luna owns scoped implementation, required checks, candidate
commits and the complete review loop: request an independent Luna review, inspect
proof and findings, verify and fix actionable issues, rerun affected checks,
commit fixes, and obtain a clean review of the new range. The reviewer must be a
different agent from the implementer. The worker hands Sol a clean committed
range and evidence; Sol owns final integration and acceptance. Workers claim and
renew child cards at least every 30 minutes. Follow project instructions over
these defaults.

Jev supplies **advice** about readiness, splitting, recovery and review escalation.
Use only an explicitly prepared, sanitized, project-scoped summary. Run
`node <skill>/scripts/workflow.mjs decide <profile> <state.json> <new-receipt.json>`.
Review-phase decisions write a local `skipped` receipt routed to `sol_review`,
without a Jev call or API key. Exit 0 can mean this deterministic local route;
it never means OCR acceptance. Treat exit 2 as escalation to Sol. The helper never starts workers or approves
anything. Inspect advice and freshness; record Sol's actual decision and evidence
reference on the card. Missing credentials/service, uncertainty or bad output must
never become permission to skip checks. No confidence value proves correctness.

**OpenCodeReview is mandatory for every committed implementation and fix range.**
The implementing worker runs the project's fixed-range wrapper. A separate Luna
agent reviews; the implementer checks full selected/excluded coverage and source-
backed findings, fixes actionable issues, runs affected checks, commits the fixes,
and obtains a fresh review of the new range. Resume incomplete reviews on unchanged
input when practical.
Use the project's selected primary lane; explicit `reviewMode:primary` authority
permits an independent host-selected Luna review without a paid native first
attempt. Native remains default where the project has no policy. Never waive
failures or substitute Jev/Sol approval for review evidence. For incomplete native
reviews, prefer unchanged-input resume or bounded groups likely to progress; do not
repeat zero-progress calls.
Follow the [delegate lane in the OpenCodeReview skill](../opencodereview/SKILL.md#user-authorized-luna-delegate-lane).
Use the existing range-bound authorization; do not ask again when it already covers
the review. Preserve native reports/findings. Require exact full-range selected
coverage, excluded-file inspection, and honest host-selected reviewer identity.
Treat native comments as hypotheses: record one source-backed disposition per raw
comment. The implementing worker fixes actionable findings from either lane and
keeps original and fix-range evidence. A clean delegate proof satisfies only the
authorized delegate review gate; it does not relabel native evidence or waive bugs.
Final required checks and integration must pass before marking done. The board
tracks implementation, review, validation, blockers and handoffs; it grants no
live-action authority.

After accepted integration, Sol must complete [worktree and branch cleanup](references/parallel.md#cleanup-before-closure)
before closure: retain evidence outside disposable checkouts, remove eligible
worktrees and merged local branches, and record the result. Retain active, dirty,
divergent or otherwise unsafe resources with a concrete reason and next action;
do not silently leave cleanup for a later session. This applies to single-worker
and parallel work alike.
