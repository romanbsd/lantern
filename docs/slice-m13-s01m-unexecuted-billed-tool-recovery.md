# M13-S01m — Recover unused billed-tool reservations

Implemented, with local validation tracked below. This is human accounting
recovery, not provider reconciliation or permission to dispatch.
Apply the normal deployment migrations before using recovery; migration `0072`
adds its required receipt table. No active Eve session is required.

## Operator workflow

Open **Applications → Autonomy → Billed-tool admission history** at
`/applications/:applicationId/autonomy/admissions`. In **Recover an unused
billed-tool reservation**, enter the canonical billed-tool call UUID (not its
Eve invocation string), then choose **Preview unused reservation**.

An eligible preview shows the current authorized call, reservation ID and held
USD-micros estimate. Enter an audit reason, check the confirmation box, then
choose **Confirm unused reservation release**. The dashboard refreshes only
after verifying the scoped, request-correlated recovery receipt.

Executing, ambiguous, preparing, settling and terminal calls are ineligible.
Only the reviewed UnifAPI public-read tool with its exact canonical budget
attribution qualifies. Missing/legacy attribution is refused; absence of a
provider response or a historical admission refusal does not prove safe release.
Inactive applications and stopped parent runs can recover genuinely unused
funds without being resumed or changing any policy or stop control.

After a timeout, malformed/mismatched receipt or server error, inputs stay
locked. **Retry saved recovery request** resends the exact command and UUID.
Even a later authentication refusal cannot resolve the earlier unknown outcome.
Copy **Saved recovery command** before navigating away; persistence is limited
to the mounted page session, not durable browser storage. A first deterministic
non-timeout 4xx refusal clears the review and requires a fresh preview instead of replaying
a stale release automatically. Reasons should not contain credentials or PII.

## Authority and persistence

Shared strict contracts define `billed_tool.recovery.preview` and
`billed_tool.recovery.release`. Both use the authenticated Payload command relay,
the typed operator dispatcher and `BilledToolRecoveryService`. The relay supplies
the human actor; command input cannot forge it. No agent-facing recovery route
or provider call is introduced.

`PostgresBilledToolRecoveryStore` previews a repeatable-read canonical snapshot,
not admission history or memory. The digest includes exact microsecond call
timestamp, immutable request identity and canonical ledger/attribution state.
There is no time-based authority grant: every confirmation rehydrates and checks
the current state under locks. A different digest is a typed conflict.

Confirmation locks application, call and reservation in dispatch-compatible
order. It stages the fixed `operator_unexecuted_recovery` release outcome through
the existing call-store seam, releases accounting through the existing budget
store, finishes the call, and saves the human receipt in one transaction. The
existing outcome-before-accounting SQL guards are retained. Receipt persistence
failure rolls back all three state changes. Dispatch and recovery cannot both
win; released calls cannot be sent to a provider by the dispatch path.

Migration `0072_billed_tool_recoveries.sql` adds scoped, immutable receipts with
canonical call/reservation foreign keys and released-outcome validation. Request
identity includes actor, scope, call, snapshot and reason. Exact replay returns
the original receipt before current-state evaluation; reuse with different input
or actor is a conflict. Receipts are durable audit even if the searchable audit
sink is unavailable. The service also emits scoped audit/operational events,
without logging the free-text reason, sessions, secrets or provider payloads.

Recovery UUIDs are normalized to lowercase by the shared contracts before
snapshot correlation, persistence and request hashing. Mixed-case aliases replay
the same logical request rather than failing PostgreSQL UUID/string guards.
Receipt reasons share the input's nonblank trimmed validator. A post-commit
secondary audit/logger error propagates as an unknown response without emitting
a false recovery-failure event; the transactional receipt remains recoverable.

## Verification and limits

Contracts and authenticated-relay tests check confirmation, scope and actor
authority. Dashboard interaction tests cover preview-only behavior, duplicate
submission, correlated receipts, stale refusals and exact ambiguous retries.
Real PostgreSQL tests inspect independent call, ledger and receipt state for
concurrent replay, dispatch races, microsecond stale previews, cross-application
requests, actor/request conflicts, legacy refusal, stopped parents, immutability
and transactional rollback when receipt insertion fails.

These tests do not exercise a real provider, browser or VPS. Executing/ambiguous
provider reconciliation, recovery of abandoned `settling` transitions and durable
browser recovery remain separate slices. No heuristic/LLM judgment can authorize
release. Next bounded feature: a scoped operator recovery queue listing held
authorized and ambiguous calls, including those with no admission history,
while keeping ambiguous items read-only until provider-specific reconciliation
is designed and tested.

Before OCR, local validation passed on 2026-10-06: 25 focused contract/relay/accounting/UI
checks, 66 serialized real-PostgreSQL admission/recovery/attribution/budget/
migration checks, full quality (3,474 tests and 23 recorded-session tests),
targeted CMS lint, and the production server/Eve/Payload build. Final UI
hardening also passed 10 rendering/interaction checks and a fresh Payload
build/package. Coverage: 87.93% lines, 86.69% statements, 85.24% functions,
80.49% branches. The disposable PostgreSQL container was stopped.

Configured OCR completed all 15 selected source items and returned five
findings, all addressed: UUID canonicalization, receipt reason normalization,
explicit first-attempt capture and retry-button type, and separating committed
recovery from secondary audit failure. Two LLM rounds timed out, but the final
manifest reports complete coverage with no failed items. Tests and docs excluded
from OCR were inspected locally. Corrections passed 27 focused checks, the same
66 serialized PostgreSQL checks, targeted server/CMS lint and package builds;
the corrected Payload build/package also passed. The configured correction
review completed all five selected source items with no further findings.
One search expression failed (unescaped `.pipe(`), but the final manifest reports
complete coverage and no failed review items. Both review runs used the configured
provider/model unchanged. The fresh correction-test PostgreSQL container was
also stopped. These are local checks, not a production-readiness claim.
