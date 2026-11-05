# Operating procedure

## Intake and research

Read repository instructions, existing specs, worktree status and local board
protocol. Search project memory when available, then verify current facts. For
structural exploration use the project's graph skill, including coverage checks
and source fallback. Do not automatically install a new framework. Compare the
existing tools/libraries, upstream APIs, maintained adapters and small extensions;
record sources, version/pin, suitability and the decision in the spec.

Clarify only material missing requirements. Establish the user outcome, authority,
acceptance evidence and non-goals. Preserve unrelated work. For substantial work,
create an isolated branch/worktree if the checkout is shared; point its profile's
repositoryRoot at that checkout while retaining the canonical shared boardDir.

## Specification and board

Use [the spec template](../assets/spec.md) proportionately. Sol owns architecture,
contract decisions and adverse cases. Each implementation slice must have owned
files, deterministic acceptance, dependencies that actually exist, and an
integration exit. Reuse existing specs rather than reproducing them in cards.

Configure one canonical board per project. Restore or initialize only when no
board exists and its location is agreed. Never create a board in every worktree.
Use the helper's `board <profile> ...` wrapper for supported operations; it passes
the configured directory and persistent OS lock. Other mutation paths must use
the same lock. Keep the lock file. The TUI is observation-only during agent work.
Local claims coordinate collaborators, not distributed machines or security.

Keep new incomplete specs in backlog. Sol may promote a user-authorized bounded
slice to todo after checking acceptance and dependencies. Read before claiming.
Use a unique session name from `kanban-md agent-name`, then:

```sh
node <skill>/scripts/workflow.mjs board <profile> pick --claim <session> --status todo --move in-progress
node <skill>/scripts/workflow.mjs board <profile> show <id>
```

For explicitly assigned/review work use `edit <id> --claim <session>` and stop on
refusal. Record base SHA, branch/worktree, owned paths, spec, adverse cases and
next action. Missing dependency ids are an error even if kanban-md treats them as
satisfied. Before editing source or dispatching a worker, verify the claim and
read the complete card. Renew at phase boundaries and at least every 30 minutes.
For parallel tasks, Sol owns the parent and each worker claims a separate child;
follow [parallel worktrees](parallel.md) before fan-out.

## Jev and bounded Luna implementation

Write a state file using [the synthetic example](../assets/decision.example.json)
as a shape, replacing every field with current task facts. Include the spec's
acceptance gaps, scope size, last implementation/check results and requested
phase in the summary. Send no credentials, PII, provider bodies or unnecessary
source. It is explicitly selected external model input, not a repository scan.

Run `decide` with a **new** receipt path under an ignored private directory.
Keep the input and receipt together for traceability; receipt stores a digest,
not the summary. Never reuse pending/complete receipts to send another request.
The helper's `doctor` checks local prerequisites and key presence only; it does
not probe Jev service or network availability.
After a crash, inspect pending evidence; an ambiguous call may already be billed.
No automatic retry or implied total dollar budget is provided. One invocation
makes at most one capped request. Sol sets an intentional per-slice call budget
and records calls, returned usage and unavailable cost before further requests.

Review phase has a fixed `sol_review` route: `decide` writes a scoped local
`skipped` receipt (`deterministic_review_route`) without API-key checks or provider
dispatch. Its null answers/model/usage do not claim model advice. CLI exit 0
records this local routing decision, never review acceptance. Planning and
implementation retain their configured Jev calls and fallback behavior.

Advice is not a command. High confidence with `ready`/`bounded`/`continue` can
inform Sol's delegation; split/revise/replan routes require Sol to address the
specific issue; `ask_user` matters only for truly missing user input. Any uncertain
answer, low confidence, invalid response, missing key or failure escalates to Sol.
The initial 0.8 threshold needs evaluation on actual project cases. Do not treat
typed answers as truth or use Jev to waive OCR, permissions or acceptance.

Use the worker brief. Luna receives only the relevant spec, exact ownership,
contracts, evidence, commands and stop conditions. Say explicitly that other
agents may be editing and that unrelated changes must be preserved. Require
focused behavior tests first, including refusal/adverse paths. Luna must stop
and return to Sol on ambiguous requirements, ownership conflicts, architecture
changes, unavailable required tools or repeated same-cause failures. Sol may
refine the brief and delegate again; never loop blindly. Two failed attempts on
the same cause trigger diagnosis/replanning by Sol before another attempt.

## Review, acceptance and closure

1. The implementing Luna inspects its diff, tests and declared gaps, including
   production callers, authorization, lifecycle and other relevant invariants.
2. The implementing worker runs focused checks and inspects docs/tests omitted by
   review. Build changed shared artifacts when required. Commit only owned paths
   after validation; follow the
   user's commit policy. Without authorization to commit, hand off for that step
   and leave the slice open because committed-range OCR cannot be completed.
   If serialized acceptance stops at a cheap static failure, fix related findings
   together and finish the remaining configured static checks (such as formatting,
   lint, types and unused exports) before starting a fresh paid review or repeating
   expensive build/SQL checks. This preflight diagnoses the batch; it does not
   replace the full canonical gates after review.
3. Capture full base/head SHAs once before preview, replacing the profile
   placeholders with those same values for both commands. Use a clean isolated
   coordinator; never recalculate a mutable HEAD between preview and execution.
   Use the project's selected primary lane once. The project's fast-path profile
   prepares an authorized primary Luna request after scope/preflight; the worker
   coordinates one independent Luna reviewer. This needs no failed native attempt.
   Inspect official selected/excluded files; preparation is not review completion.
   Collect the complete bounded review pass before sealing a fix batch. Preliminary
   findings may be implemented in an isolated branch while review continues;
   freeze the next request after the reviewer confirms its full pass is complete.
   Preserve earlier findings and failed attempts, then verify the entire final range.
   For a task explicitly choosing native OCR, run its preview and inspect selected
   files. A preview is not acceptance. Legacy native projects use
   `node scripts/review-slice.mjs --from <base> --to <head> --preview`, then
   `node scripts/review-slice.mjs --from <base> --to <head>`. The wrapper rechecks
   source/HEAD after preview and graph readiness before paid dispatch. Other
   projects use the installed OpenCodeReview skill wrapper. Keep configured
   provider/model/credentials.
4. Prefer native unchanged-input resume or bounded group recovery when it is
   likely to make progress. Native unchanged-input resume reuses completed native
   items; a new native group pass reviews the full selected set. The implementing
   worker follows the authorized primary lane and owns its review/fix cycle. Do
   not repeat zero-progress calls just to exhaust recovery. The
   user must have explicitly authorized this lane within scope. Retain native
   reports and findings unchanged. Treat native comments as hypotheses: require
   `nativeCommentDispositions` with exactly one source-backed receipt per raw
   native comment across the groups, as specified in the project validation docs.
   Fix actionable findings from either lane. A clean delegate proof can satisfy
   the authorized delegate review gate while native findings remain unchanged;
   this does not relabel native evidence or waive bugs. The workflow coordinator
   records the applicable user instruction in a separate
   range-bound authorization file; this does not ask the user to reapprove a
   range already covered by that instruction. Use the
   [OpenCodeReview delegate lane](../../opencodereview/SKILL.md#user-authorized-luna-delegate-lane)
   and the project's validation documentation for exact commands and proof
   requirements. The host must select GPT-6-Luna explicitly and record the actual
   reviewer identity and results; neither a local router nor an embedded report
   grants authority. Require fresh full-range proof: every selected path is
   covered exactly once, every excluded path is inspected, inputs/rules/context
   match the frozen source, and there are no findings, failed/waived items or
   tool failures. A historical native subrange remains provenance only. This
   lane does not label native evidence clean or waive any required gate. An
   incomplete delegate request may continue with its missing independent groups
   only while the frozen request remains unchanged. Source/range/rules/context
   changes require a new request and full-range proof; never use native resume on
   a delegate aggregate.
5. Failed, partial, stale, malformed, empty-coverage or tool-failure reviews leave
   the task open. For native OCR, inspect its wrapper report and resume the
   unchanged report with `--resume <reportPath>`; never combine preview and
   resume. Use the OCR skill's bounded native recovery when it can preserve work
   or make progress. Do not apply native resume to delegate evidence.
6. The implementing worker verifies actionable findings from either lane, fixes
   and tests them, commits scoped fixes, then reviews the new committed fix range.
   Record accepted coverage for the original and fix
   ranges. No new source changes may remain uncovered. Any later source change
   invalidates relevant test/build/fingerprint evidence; repeat affected gates.
   Treat related findings from one round as one tested fix batch on the existing
   card, not one card or review per comment. Review the completed fix range once.
   Do not automatically repeat an already covered original range; integration
   reviews cover new combined source when needed. Keep one cumulative review
   allowance through full review, resumes, groups and fixes. Stop and replan on
   exhaustion or unchanged no-progress; a new invocation does not reset spending.
7. Follow the project's focused-task/batch cadence and risk/release triggers.
   Admit reviewed task receipts only under its declared batching policy. Do not label a focused receipt full acceptance. Run the
   project's complete acceptance commands when due from its profile/instructions,
   serializing shared resources and PostgreSQL suites as required. No Jev result
   changes their meaning. Evidence must identify the exact integrated SHA.
8. Integrate only within user authority. If merge is separate, hand off to review
   with claim release; keep the card open until the integration exit is met. Done
   requires accepted full-range review evidence for the authorized lane, all
   required tests/build and integration. A child
   card's closure never closes a parent outcome or production gate automatically.
9. Before marking done and releasing the claim, perform
   [cleanup](parallel.md#cleanup-before-closure) from a retained checkout. Remove
   eligible worktrees and merged local branches after preserving their evidence.
   Record removed paths/branches, the accepted integration SHA and evidence
   locations, or a concrete retention reason and next action for each resource
   kept. Repeat this step when a previously blocked integration is accepted;
   cleanup is part of closure, not an optional future maintenance task.

For a blocker or unfinished yield, use `handoff <id> --claim <session> --note ...
--release`. Record scope, base/current SHA, worktree, actual passes/failures/unrun
checks, OCR report, next action and blocker. Do not overwrite another claim.
After an ambiguous board mutation inspect `show` before retrying. Release only
your own completed claim; installed kanban-md rejects edit claim+release together.

Measure accepted slices, escaped defects/rework, wall time, provider usage and
human intervention. Keep Jev advice and Sol dispositions to evaluate routing;
avoid optimizing worker count or raw token/activity metrics. State evidence as
implemented, tested, real-service tested, end-to-end exercised or production proven.
