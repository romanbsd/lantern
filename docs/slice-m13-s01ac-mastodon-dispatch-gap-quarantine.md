# M13-S01ac: quarantine an unanswered Mastodon dispatch

This slice records local missing-result inference and quarantines an expired
action. It **does not contact Mastodon, fabricate a provider response, accept a
publication, release a guard, or authorize retry**. Historical inference cannot
prove worker death or provider inactivity. Missing-result investigation follows
next; it is not claimed here.

## Operator workflow

Open Payload's application-scoped action triage. A current dispatch-start without
a displayed provider result or gap receipt offers **Quarantine unanswered
dispatch**. Enter a reason and acknowledge unknown provider outcome. The server
checks current state: a stale/incomplete UI snapshot cannot authorize quarantine
of a live lease, changed attempt, or intent with a recorded provider result.

The command binds the exact start digest and one generated request ID. Inputs
lock, duplicate submissions are suppressed, and ambiguous retries retain the same
complete command. Keep the page open: saved identity is in memory and lost on
reload. Inspect scoped Evidence before creating another request after ambiguity.

Confirmation displays the evidence ID and refreshes triage. It confirms history,
not present action state. The snapshot includes bounded current-attempt receipts
and an omission indicator; older attempts are excluded. Gap and attribution forms
share saved-command/receipt validation while keeping their separate contracts.

## Allowed transitions

| Current state                          | Required proof                                       | Result                               |
| -------------------------------------- | ---------------------------------------------------- | ------------------------------------ |
| Executing, expired lease               | Exact current lease/attempt, unanswered start        | Atomic quarantine to reconciling     |
| Reconciling after lease recovery       | Existing scoped expired-lease event for this attempt | Record gap; retain reconciling       |
| Executing, live lease                  | None sufficient                                      | Refuse without mutation              |
| Reconciling without recorded expiry    | None sufficient                                      | Refuse without mutation              |
| Recorded provider result               | Use its own provenance                               | Refuse this command                  |
| Exact request and trusted actor replay | Existing immutable receipt                           | Confirm without changed-state checks |

The recovered-lease case cites the existing worker event; it does not invent an
expiry time after lease fields were cleared. Changed actor/input cannot replay
another receipt. A different logical request for the same intent is refused.

## Transaction and authority

`social_publication.recovery.quarantine_gap` uses the authenticated operator relay
and one `MastodonDispatchGapService`. `PostgresMastodonDispatchGapStore.quarantine`
uses the existing pool, serializes the request, checks replay first, and locks the
scoped action and exact start. It validates canonical request/admission identity,
current attempt, exact digest, and no provider result under the start lock.
The action uses a non-key-update lock: it must not block the key-share lock used
by a concurrent provider-result FK insertion while waiting for that start lock.
A coordinated real-transaction test requires retention of the late result and a
typed quarantine refusal, not a deadlock disguised as refusal.

The application must be active; the action must remain executing or reconciling,
with no response/provider reference. Live lease, stale digest, foreign scope,
mismatched admission or unproven expiry fails closed. Expiry uses the database
clock. Expiry eligibility compares the raw PostgreSQL timestamp to the recorded
clock in SQL, matching the immutable-evidence guard; a JavaScript millisecond
floor must not turn a sub-millisecond live lease into an eligible one. Receipt
display timestamps use millisecond precision. A narrow boundary refusal is safe
to retry with the same uncommitted logical request.

One transaction records immutable `mastodon:dispatch_gap` evidence, quarantines
the action with `mastodon_dispatch_result_missing`, clears its execution lease,
and records a stable company event. Persistence faults roll everything back.
Approvals, budgets, stops, kill switches and controls are untouched; publishing
can remain held while a historical uncertainty fact is retained.

The receipt explicitly says `local_missing_result_inference`, unknown provider
outcome, and no dispatch/replay permission. It preserves the start/digest, trusted
actor, reason, expiry or recovery-event ID, and trusted observation time.
`actionQuarantined` describes the committed effect, not current state on replay.
This is canonical evidence, not derived memory.

## Late results and persistence

A gap is not a provider checkpoint. Actual late results remain appendable through
`finish`. Both operations lock the start: if the result wins, quarantine refuses;
if quarantine wins, its missing-at-read-time inference survives alongside the
later actual result. Neither path sends another request or clears account guards.
If a late uncertain result belongs to the current attempt, existing result-bound
recovery may use it. A gap alone cannot use that workflow yet.

Additive migration `0082_mastodon_dispatch_gaps.sql` protects gap evidence against
update, delete, source rewriting and truncate (owning-application deletion remains
possible), validates scoped unanswered intent and expiry on insertion, and
enforces one gap per scoped intent. Generic evidence writes reserve this source.
Triage hydrates history in a bounded batch, without per-item query fan-out.
Existing migration checksums are unchanged.

Confirmations emit warning-level safety audit with scoped IDs and a stable dedup
key. Replays repair post-commit audit faults; repeated confirmation logs are not
repeated mutations. Reasons, credentials and raw provider bodies are not logged.
Refusals use existing classified HTTP warning/error handling.

## Verification and remaining work

Real PostgreSQL tests use actual admission/start seams stopped before a provider
result. They cover expired/recovered/live/stale/foreign/digest cases, result races
and late completion, replay conflicts, rollback, immutability, concurrent
authenticated HTTP, current-attempt triage, and unchanged controls/publication
calls. Contract/service/UI tests cover acknowledgment, safe audit confirmation,
ambiguity, duplicate suppression and dishonest receipts. Gate/review results are
recorded after validation.

Local validation (2026-10-08): production build and the full quality gate passed.
The PostgreSQL/HTTP/contract/UI/migration run passed 230 tests; the additional
history/triage suite passed 33 tests. The full gate passed 3,808 tests (90 skipped)
plus 23 isolated VCR tests. Coverage: 86.77% statements, 80.84% branches, 85.18%
functions and 87.96% lines, with unchanged thresholds. The committed-range OCR
review follows this validation; no review-clean claim is made before it completes.

Initial OCR was partial: 15 of 21 files completed and six timed out (not a clean
review). Its missing-snapshot finding is fixed: gap arrays and omission flags are
required, so absent data cannot silently become observed zero. Form validation
messages now explain each acknowledgment separately. Self-review also makes gap
event identities explicitly application-scoped.

The digest-remount suggestion is intentionally not applied. A recorded observation
is immutable; changing its digest prop must not discard a saved ambiguous request
and silently create another logical operation. A regression test preserves the
exact saved command across that prop change. Application/action/target changes
still remount; operators inspect Evidence before explicitly reloading for a new
operation. Complete review coverage and fix validation follow below.

Post-fix production build and all 265 focused tests passed. The full quality gate
also passed, with its original coverage thresholds; final review resumes the
timed-out work rather than treating the partial report as acceptance.

The resumed final-range review completed all nine previously unfinished items
(the other twelve were cached), with no failed items/tool failures. Its fractional
lease-expiry finding is fixed with a scoped SQL comparison against the exact same
recorded clock used by the guard, without modifying applied migration `0082`.
The real PostgreSQL regression demonstrates a `.123456` expiry is refused at
`.123000` and eligible at `.124000`, and verifies foreign-scope refusal.
The actual quarantine method also returns the typed refusal at that boundary,
leaving the action executing and adding no gap evidence. Final validation passed:
165 real-PostgreSQL publisher tests, the production build, and the full quality
gate (3,810 tests plus 23 recorded-session tests; function coverage 85.18%).
OCR reviewed the committed precision fix (`e94f924..43ee4e2`) with configured
provider/model settings: complete, one selected source file completed, zero
findings, failures or tool failures. Tests and documentation are excluded by
OCR's defaults and were inspected locally.

Controlled seams do not prove live Mastodon, production deployment or genuine OS
process death. Approximate completion remains **83%**. Next: queued GET-only
investigation with explicit immutable gap provenance, then attribution and
verified acceptance for those observations.
