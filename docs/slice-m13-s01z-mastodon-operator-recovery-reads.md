# M13-S01z — queued operator Mastodon recovery reads

Operators can request a **read-only** recovery observation for a current
reconciling Mastodon dispatch with an already-recorded uncertain provider
result. This does not publish, accept a candidate, mark the action succeeded,
clear an account guard, or change approval/policy state.

## Request a recovery read

Open the application's Autonomy admission-history page and select the uncertain
action. The triage card offers **Queue read-only recovery** for each recorded
uncertain current-attempt result. Enter an audit reason and submit. The response
identifies the queued run; inspect its status in Runs and refresh the triage
snapshot after the worker finishes.

If queue confirmation is ambiguous, submit again: the component retains the
same scoped request and UUID, even if the reason field changes. Concurrent
submission is blocked. A confirmed request can be followed by **Start a separate
recovery read**, which explicitly creates a new logical operation. A classified
HTTP refusal is shown with its status while retaining the saved request: it
cannot prove that an earlier ambiguous attempt did not enqueue work.
Navigating
away before confirmation loses the component's saved identity; inspect Runs
before starting another request. Queue replay never authorizes a POST.

The shared command is `social_publication.recovery.read`, with application ID
and an input containing `requestId`, `actionId`, `dispatchStartedId`, and `reason`.
It uses the existing authenticated Payload command relay. HTTP validates the
canonical scoped target and queues capability
`social.publication.reconcile.mastodon` through the existing run coordinator.
It does not call Mastodon itself. The request, command message and queue entry
use the existing transactional run transport, with operator-attributed audit.

## Worker boundaries

The deterministic handler requires a human-requested run. It rechecks the
current reconciling action, active application, exact current-attempt dispatch,
uncertain provider result and canonical request digest. It derives the account
and approved text, including the same tracked canonical destination URL used
by the publisher, from authoritative records—not operator-supplied copy.

Before reading, it requires an enabled application/company-scoped Mastodon
connection with the exact account binding and accounts/statuses read scopes.
It verifies the credential's account identity and honors cancellation before
provider calls by returning a benign cancelled result, not attempting to fail a
run already marked cancelled. The worker retains that output without a status
query, observation or transport retry. Publishing may remain killed or blocked; this path never needs
write permission and its client seam exposes no publish operation.

Cancellation racing a failed credential read retains a safe failure marker in
the cancelled run output; it never attempts to fail a run already cancelled.
Malformed requests use the same cancelled-result shape and cancellation log,
with null target IDs rather than unvalidated identifiers. Raw provider failure
bodies are not retained or logged.

The existing bounded observation recorder applies the original dispatch-clock
window, account/text matching, duplicate/full-page refusal and safe metadata
rules. The observation ID equals the run ID, linking it to the operator request.
Once a scoped observation is persisted, replay returns that fact without
another provider call. The worker closes its HTTP client; failures are safely
logged and fail non-retryably rather than silently reissuing reads. Failed status
queries retain `read_failed` observations with unknown counts.

A positive candidate is still a heuristic provider source claim. This handler
deliberately discards the recovered status as an execution result: only the
safe observation becomes run output and triage history. The original action
and immutable uncertain checkpoint remain unchanged. Explicit operator
acceptance/materialization needs a subsequent slice.

## Limits and follow-on

- Only recorded uncertain results are supported. A crash between dispatch intent
  and provider-result recording remains unknown and is refused; no checkpoint is
  fabricated to make it eligible. Legacy actions without checkpoints are also
  refused. Run the existing expired-lease recovery before requesting diagnostics
  for a still-executing crashed action.
- The recent-status sample may no longer contain an older publication. A full
  page, no match, provider outage or delayed visibility cannot prove absence.
  The original clock-skew and matching compromises in
  [S01y](slice-m13-s01y-mastodon-reconciliation-observations.md) still apply.
- The queue preflight can reject stale target state even when an earlier logical
  request already exists. Preserve the request and inspect Runs; do not infer
  rejection means an earlier enqueue did not commit.
- No new database, pool, worker service, provider dependency or mutation retry
  mechanism is introduced. Docker/native deployment use the existing worker.
- Next: a separate reviewed acceptance command for recorded unique candidates,
  with canonical evidence and approval constraints; model missing-result crash
  gaps additively as a distinct extension. Neither
  should infer permission to repeat the original write.

## Verification

Unit and interaction tests cover scoped requests, identity reuse, mismatched
queue responses, duplicate submission, malformed input, actor/binding/account
refusal, cancellation and persisted-read replay. Real PostgreSQL checks exercise
the recovery service, canonical run/message persistence and worker runtime
against authoritative stores while using a controlled provider/queue delivery
port. They verify the observation in triage and unchanged reconciling action and
account guard. These are not live-provider, real pg-boss restart or VPS proofs.

### Validated gates — 2026-10-08

- Final `./scripts/quality.sh`: **3,721 passed / 90 skipped**, plus **23 VCR
  tests**. Formatting, lint, workspace type checks, unused-code and shell checks
  passed. Coverage: statements **86.67%**, branches **80.60%**, functions
  **85.03%**, lines **87.88%**. Function-coverage headroom remains narrow.
- Focused serialized suites: **213 passed** across six files, including the
  authenticated Payload command, PostgreSQL coordinator/run/message/worker/store
  path, immutable triage observations, UI identity retention and real cancelled
  run persistence. Tests include failed credential verification racing
  cancellation and malformed-input cancellation with the expected event log.
- Full production builds passed, including all Eve roles and packaged Payload,
  using only disposable database credentials. The complete existing production
  migration chain installed successfully; this slice adds no migration.
- OCR used its configured provider/model unchanged. The initial review completed
  **16/16 files**, zero failed files/tool calls. Its findings were addressed:
  cancellation versus failure accounting, explicit HTTP refusal diagnostics,
  typed result filtering, import grouping and stale helper references.
- One intermediate fix review was **partial (5/6 files)** because the handler
  timed out; it is not counted as clean. A cumulative review completed the three
  remaining handler/UI files with zero failed files/tool calls. Its remaining
  cancellation-shape finding, and the narrow race review's missing-test finding,
  were fixed. The final committed handler review completed **1/1 file**, zero
  findings and zero failed files/tool calls. Tests/docs were inspected locally.

The disposable PostgreSQL fixture was removed after validation. No live
Mastodon mutation, real-service recovery, browser drill, pg-boss crash/restart
drill or production deployment is claimed.
