# Share review allowances and batch fixes

## Scope

Bound development-review spending across full reviews, unchanged resumes,
group recovery and committed fixes. Keep native evidence and exact coverage
acceptance unchanged. This is a cooperative local development guard, not a
production billing system. No dependency, native OCR fork, model change,
partial-seed reuse or alternative application-validation lane belongs here.

## Contract

- Both portable review commands use one persisted allowance before every paid
  dispatch. Preview never creates, reserves or spends an allowance.
- Default to `review-allowance.json` in the checkout's existing ignored artifact
  directory. This stays the same across base/head changes. `--allowance FILE`
  selects a shared Git-ignored file under `.ocr-review` or `.lantern-dev` for
  fixes in other worktrees or a distinct explicitly funded task. Bind it to the canonical Git common directory and
  reject other repositories, symlinks, malformed state and unsafe locations.
- `--task-budget TOKENS` and `--task-minutes MINUTES` set initial limits;
  defaults are 5,000,000 reported tokens and 20 active provider minutes.
  Existing limits never reset or increase implicitly. Conflicting explicit
  limits refuse. Existing per-invocation `--budget` remains an upper bound;
  dispatch uses its minimum with the remaining task allowance. Report that
  effective allowance rather than implying the native budget is a strict
  provider-side cap: native final rounds can overshoot a token ceiling.
- Save a reservation before dispatch and serialize dispatches sharing a file.
  Atomic updates and a persistent pending reservation make crash/ambiguous
  recovery fail closed. Never auto-break locks or replay an unsettled call.
- Charge valid native total tokens once, including cache reads already in the
  total. Missing/invalid usage charges the full reserved token allowance; never
  assume zero. Preserve raw results and existing classifications. A settlement
  failure must block further calls, not silently refund spend.
- Accumulate actual active dispatch duration. Pass remaining milliseconds to
  the production runner and terminate the review process tree at the deadline
  with bounded cleanup. Timed-out calls remain unsuccessful. No full source
  contents or provider bodies belong in allowance state.
- Bind progress to source fingerprint, resolved range, saved context digest and
  exact selected group (full review has its own identity). First attempt sets
  the baseline. Completed/reused coverage must increase on an identical
  continuation; otherwise refuse the next identical dispatch. Changed source
  or a different bounded group permits replanning within the same remaining
  allowance. Never convert incomplete coverage or failed tools to acceptance.
- Saved report allowance references propagate to resume and grouped recovery;
  a caller cannot silently switch them. Historical reports without a reference
  start tracking only at their first protected dispatch; do not claim older
  usage was retroactively counted. Separate budgets require an explicit new
  file, not an automatically generated one.

## Batch review workflow

All verified related findings from a review round form one fix batch. Test the
batch, commit it, and review that committed fix range once. Do not create an OCR
round or a task card for each comment. Preserve original completed coverage and
review its fixes; a new combined review is needed when integration changes the
covered source, not as an automatic duplicate of an already covered range.
Never edit the frozen checkout during an active review. Exhaustion/no progress
requires a reported replan; it is not permission to mark review clean.

## Adverse cases and evidence

Exercise the actual portable entrypoints with otherwise valid fake native
reports: full-to-resume and seed-to-groups share spend, fix commits keep the
same allowance, low remaining tokens clamp native argv, cache is not added
twice, unknown usage consumes the reservation, unchanged no-progress refuses
before provider dispatch, changed source/groups retain the cumulative cap,
concurrent dispatch/foreign repository/corrupt state/pending reservation refuse,
preview is free, explicit limits cannot reset state, and resumed reports cannot
switch allowances. Include a real short-lived process deadline test, including
descendant cleanup on POSIX. Tests/docs remain locally inspected. Batch fixes
and perform one fixed final review plus the required unchanged-source checks.
