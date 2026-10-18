# Reusable supervised development workflow

User-approved scope: a Codex skill with local helpers, GPT-6.1-Sol planning and
specification, GPT-6-Luna implementation, kanban-md tracking, advisory TypeSafe Jev
routing, and mandatory OpenCodeReview. This is development tooling, separate from
Lantern's runtime agent control plane.

## Reuse decisions

Research checked on 2026-10-18, before implementation:

| Existing tool                                                                                                                                                                                                                                | Useful capability                                                 | Decision                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents)                                                                                                                                                              | Explicit model/effort selection and bounded fresh-context workers | Use native delegation, rather than another agent runtime                                         |
| [Spec Kit](https://github.com/github/spec-kit)                                                                                                                                                                                               | Specification, plan, tasks, implementation and convergence        | Adopt artifact discipline; avoid a second task authority                                         |
| [BMAD](https://github.com/bmad-code-org/BMAD-METHOD)                                                                                                                                                                                         | Scaled planning and specialized roles                             | Adopt proportional planning; avoid installing a competing role system                            |
| [Task Master](https://github.com/eyaltoledano/claude-task-master)                                                                                                                                                                            | AI task decomposition and MCP task operations                     | Keep existing kanban-md ownership and dependencies                                               |
| Installed kanban-md 0.39.0                                                                                                                                                                                                                   | Markdown tasks, dependencies, cooperative claims                  | Reuse under the project lock protocol                                                            |
| Existing OpenCodeReview skill and Lantern adapter                                                                                                                                                                                            | Fixed-range, exact-coverage review and resumable reports          | Reuse unchanged; mandatory for every implementation/fix slice                                    |
| [TypeSafe HTTP API](https://docs.typesafe.ai/api), [JS SDK](https://docs.typesafe.ai/sdk/javascript), [Choice](https://docs.typesafe.ai/primitives/choice), [function routing cookbook](https://docs.typesafe.ai/cookbooks/function_calling) | Typed choices, probability distributions and confidence           | Small standard-library HTTP adapter; no SDK retry/compression dependency for one bounded request |

The parallel extension uses native [Git worktrees](https://git-scm.com/docs/git-worktree)
(checked 2026-10-18), rather than another scheduler. Existing
`scripts/measure-phase.mjs` measures external command checks and remains useful
for those; native planner/worker phases need explicit timestamp/usage events, so
the portable ledger complements that utility rather than replacing its gates.

Pin Jev to `jev-1.13.0`, the current stable alias target documented in
[Models](https://docs.typesafe.ai/models), rather than the moving preview alias.
Record the model actually returned. Review the pin and evaluate fixtures before
changing it. Thresholds are provisional routing preferences, never calibrated
proof of correctness or permission.

## Artifacts and execution

The portable bundle is `skills/sol-luna-workflow`. A discoverable installation
copies that bundle into a Codex skills directory; setup must refuse overwrite.
Each project supplies a versioned JSON profile with explicit project id, absolute
repository/board paths, exact model ids, timeout, confidence threshold, and check
commands represented as argv arrays. No credentials belong in profiles.

Sol owns research, requirements, architecture, adverse-case matrix, task readiness,
worker boundaries, review interpretation and integration. Luna gets a fresh,
bounded brief and owns only assigned files. Independent tasks may run concurrently
in separate Git worktrees and branches with separate child claims and validation
resources. Shared contracts and dependencies must land before dependent fan-out.
Sol retains its parent claim; workers renew their own child claims. Single-card
delegation may use Sol's recorded claim, without competing for that same card.

The skill defines intake → research → spec → ready card → claim → Jev advice →
Luna implementation → focused validation → scoped commit → OCR → verified fixes
and fix-range OCR → final project acceptance → integration → done. Backlog is
never selected for implementation without refinement. No automatic merge, push,
deployment or publication is introduced.

Helper commands: `doctor <profile>`, `board <profile> <kanban argv...>`, and
`decide <profile> <state.json> <new-receipt.json>`. Doctor is read-only/offline.
Board always supplies the configured `--dir`, rejects caller scope overrides,
and serializes every invocation with persistent OS locking (macOS lockf, Linux
flock); initialization/destruction is outside this wrapper. Decision sends only
the explicitly prepared project-scoped summary, never auto-collected source or
environment. A receipt is reserved exclusively before a billed call, and remains
pending after a crash/ambiguous outcome; no automatic retries. Existing receipts
must never cause another provider call. Atomic result persistence uses owner-only
files. Errors emit sanitized reason codes, not raw provider/error bodies.

Independent Jev Choice questions cover readiness, decomposition, recovery route,
and review escalation. All include an uncertain/insufficient-context outcome.
Validate complete answer ids, enums, numeric confidence/probabilities, distribution
sum and chosen maximum before consuming. Missing key, timeout, non-2xx, malformed
response or low confidence routes to Sol; never authorizes completion or OCR
bypass. Persist request digest, scope, question version, requested/actual models,
answers, usage, timing and route. Sol records the actual disposition on the card.

## Adverse cases and acceptance

| Case                                                   | Required behavior / independent evidence                     |
| ------------------------------------------------------ | ------------------------------------------------------------ |
| Wrong/missing project scope                            | Refuse before provider dispatch or board mutation            |
| Board override, active foreign claim, lock timeout     | Refuse/propagate; never mutate another board or clear claims |
| Key missing, 401/429/5xx, timeout, malformed answer    | Sanitized receipt and Sol escalation, no retry               |
| Secret or provider body in error                       | Never print or persist raw body/error text                   |
| Low confidence / unknown choice / invalid distribution | Sol escalation; no dispatch to a worker by the helper        |
| Existing pending/complete receipt                      | Refuse before network; inspect existing evidence             |
| Partial/failed/stale OCR                               | Keep task open; resume unchanged report or hand off blocker  |
| Spec or checkout changed after advice                  | Rerun with fresh state and receipt; Sol checks freshness     |
| Concurrent file edits or dirty unrelated files         | Preserve, stop conflicting writes, commit only owned paths   |
| Tests passing without OCR/integration evidence         | Cannot mark done                                             |

Acceptance: portable helper refusal and happy-path tests, skill validation,
synthetic live Jev call using the environment key without printing it, realistic
Luna implementation exercise, scoped committed OCR, and the repository's required
checks. Local tooling tests and synthetic calls do not establish calibration,
unattended reliability, production readiness, or permissions for live actions.

## Lightweight accounting and learning (user scope extension)

Add a separate standard-library `accounting.mjs` helper and behavior tests.
Telemetry is project/task-scoped evidence, not a second task board. Store each
event exclusively as an owner-only JSON file under a private task-run directory;
reject duplicate ids, invalid order, scope mismatch and malformed values. A small
exclusive directory lock serializes writers; refuse a leftover lock for manual
inspection rather than automatically breaking it. No secrets or raw source logs.

Commands: `init <profile> <taskId> <runDir> <estimate.json>`,
`record <profile> <runDir> <event.json>`, `summary <profile> <runDir>`.
Run manifest records scope, start time, repository/base SHA and estimate
{complexity: easy|moderate|hard, expectedMinutes: number|null,
disposition: implement|split|defer, rationale: string}. Phase start/end events
have unique event ids and attempt ids, phases planning/implementation/review/
validation, and source timestamps. Summaries calculate completed phase elapsed
milliseconds, active phases separately, wall duration without summing parallel
workers, and expected-versus-observed time. A final task_end event closes timing
only; it cannot mark the board done or certify acceptance.

Usage events carry unique source identities, actor planner/implementer/reviewer/
jev, optional phase attempt, input/output/cache-read/total reported tokens and
source provenance. Missing fields stay null; no estimation from characters and
no merging cached tokens into a total whose accounting is unknown. Duplicate
source usage is rejected; partial totals must say incomplete. No billing cost is
claimed unless supplied with provenance; reported token totals are not invoices.

Review events carry stable roundId, attemptId, source report, status and severity
counts (critical/high/medium/low/info/unknown), with null counts for unavailable
findings. A resume is another attempt under the same round; summary uses the
latest attempt per round to avoid double-counting cumulative comments. A fix
range starts a new round. Failed/partial attempts remain visible. OCR report
classification is owned by the existing wrapper, never this telemetry helper.
Support explicit normalized events instead of a brittle raw-session-log parser.

Learning events record verified finding id, cause (spec_gap/implementation_error/
missing_context/tooling/test_gap), evidence, prevention, destination
(agents/hindsight/planner_memory), disposition and linked task/spec. No automatic
rewriting of instructions or knowledge is authorized by model output. Sol verifies
and applies requested scoped learnings, then records the destination evidence.
Persist a planner-memory template with evidence, scope, confidence, freshness and
promotion/retirement criteria. Consult relevant lessons before the next spec and
test whether its preventive clarification reduces recurrence. AGENTS rules are
short, stable and enforceable; Hindsight preserves rationale; planner memory holds
tentative project-specific heuristics, never task status or cross-project facts.

Tests must assert elapsed intervals/parallel wall time, incomplete token totals,
duplicate/provenance handling, rounds versus resumes and severity aggregation,
malformed events, scope mismatch, locking and state transitions. Timers start
when recorded; never fabricate missing historic timing/token data for this setup.

## Parallel worktree extension

Native Git worktrees (official git-scm.com/docs/git-worktree checked 2026-10-18)
provide branch and index isolation without a new scheduler. Existing profile
validation supports a different repositoryRoot with the same canonical boardDir.
Use that seam, no extra agent framework or database.

Add scripts/worktrees.mjs and tests/worktrees.test.mjs. Commands:
create <primary-profile> <numeric-taskId> <session> <full-baseSHA>;
list <primary-profile>; inspect <primary-profile> <managed-worktree-path>.
Use standard-library Node/Git; no shell interpolation, force/reuse/reset/delete,
provider calls, dependency install or automatic merge/cleanup. Import readProfile
and assertRepositoryScope from workflow.mjs. Primary profile always matches cwd.

Create validates the canonical task via `kanban-md show <id> --dir <board> --json`:
id equals requested numeric id, status in-progress, claimed_by exact session,
claimed_at parseable and fresh within 1h (allow small timestamp clock tolerance).
Missing/malformed/foreign/expired claim refuses before Git mutation. CLI captures
metadata only; never output task body or secrets. Tests can inject readTask.

Fixed destination <root>/.worktrees/sol-luna/<task>-<session> and branch
workflow/<task>-<session>. Full base SHA resolves to a commit; reject flag/path
injection in task/session/base. Require `.worktrees/` and `.lantern-dev/` ignored
before provisioning rather than mutating ignore policy. Resolve existing ancestors
to reject symlinks escaping the repository. Exclusive local provisioning lock
under .lantern-dev; leftover lock requires manual inspection, no auto-break.
Refuse existing branch/path/manifest. `git worktree add -b <branch> <path> <base>`
without force creates only a new isolated branch/worktree. Record success metadata
under <root>/.lantern-dev/workers/<task>-<session>.json and generate child profile
at <worktree>/.lantern-dev/workflow-profile.json (owner-only). Child profile keeps
projectId, canonical boardDir, models/checks/OCR, replacing repositoryRoot only.
If any post-create write fails, retain worktree/branch and return an explicit
recoverable failure; never rollback/delete possibly valuable work automatically.

List/inspect return managed branch/path/base/profile plus live HEAD and dirty
status, not mutable board status. Verify manifest project/primary/path and
actual Git common directory match; never follow external worktrees or symlinks.
No metadata rewrite, auto-claim, auto-close, force merge, or auto-removal.

Normal cleanup retains manifests. Enumeration must isolate entries: a verified
live checkout is `present`; a schema/scope-validated record whose checkout was
removed is `removed` with null live HEAD/dirty values and an explicit missing
code; invalid records expose only their manifest path, status and failure code.
An unrelated invalid/removed record must not hide a healthy worker or prevent its
inspection. Validate stored field types before any path operation; malformed or
foreign records never qualify as trusted historical summaries. Cover this with
one retained removed record, one healthy worker and one malformed manifest.

Parallel protocol: Sol owns parent/spec/dependency graph; first land shared
contracts. Each independent child card has one unique worker claim, branch and
worktree. Spawn fresh GPT-6-Luna high with explicit cwd instruction and absolute
profile/helper paths. Each worker renews its own claim; Sol records coordination,
not a competing claim. Dependency/lockfile/shared-contract changes serialize.
Build deps per worktree using maintained package manager and normal install policy;
never share mutable node_modules/dist/build outputs. Serialize PostgreSQL and
other shared fixture gates. Worker committed slice/fix OCR before handoff; Sol
serially integrates accepted branches, resolves conflicts, then OCRs any changed
integration resolution and validates combined checkout. Conflicts retain all
branches; never reset, overwrite or auto-abort another worker. Remove a clean
worktree only after branch reachable from accepted integration head and records
are retained; Git remove default, no force. Primary accounting receives worker
events (attemptId includes worker/task); wall time and summed worker effort stay
distinct. Helper creates worktrees, not provider authorization or a second board.

Adverse tests with actual temporary Git repositories: two simultaneously existing
worktrees at same base receive distinct branches/profiles and common board; edits
in A leave B/main unchanged; commits from A/B integrate serially and expected
combined behavior/file contents survive. Wrong claim/expired lease/missing board,
bad identifiers, existing branch/path, unignored path, foreign worktree and symlink
escape refuse without touching original files or another board. Concurrent same
provisioning name admits one or fails locked; no destructive retry. Keep tests
and implementation bounded and report explicit schema/API deviations.
