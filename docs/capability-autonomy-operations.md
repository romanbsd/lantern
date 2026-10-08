# Review and control capability autonomy

Open **Applications → your application → Autonomy**, or choose **Review autonomy
and pause controls** on a Reliability card. Select an exact capability and
action type. The workspace shows application external-action controls, the
capability pause, the active policy, and the latest 50 policy revisions.

Policy evaluation supports current-policy previews and saved-draft simulation.
Full policy enforcement across every external-action kind remains a follow-on.
M13-S01u now requires an active policy and bound approval for Mastodon publisher
writes, with current canonical evidence and lease checks. Missing policy or hard
denial prevents even previously approved work from publishing. Use the exact
tuple `social.publication.publish.mastodon` / `publish_status`; a rolling-spend
ceiling is currently unsupported for this profile and fails closed. See
[deployment boundary and refusal handling](slice-m13-s01u-mastodon-dispatch-admission.md).
M13-S01k enforces atomic
admission for `market.research.public_data` / `billed_tool_call`: an active
operator-reviewed policy is mandatory before UnifAPI dispatch. See
[setup, refusal and recovery](slice-m13-s01k-billed-tool-dispatch-admission.md).
Billed-tool rolling accounting is
available for read-only previews and simulations when attribution is complete.
Activating a policy does not bypass existing approvals, budgets, application
controls, capability pauses, or the [platform emergency stop](platform-emergency-stop-operations.md).

## Pause or resume a capability

**View Mastodon admission history and refusal diagnostics** opens the read-only
history of approval-bound publisher admission decisions. Filter by canonical
action ID and allowed/refused decision; inspect historical policy, evidence,
lease/attempt and guards separately from current action state. A permitted receipt
does not prove publication or authorize retry. No matching receipt is not proof
of provider inactivity: preflight refusals can occur before admission. See
[Mastodon history and API](slice-m13-s01v-mastodon-admission-history.md).
Filtering that page by canonical action ID also displays selected-action refusal
triage, independently of decision filters and pagination. It distinguishes
preflight-class codes without a current-attempt admission, recorded admission
refusals, failures with an allowed receipt and reconciliation-required state.
This is advisory checkpoint inference; no receipt is not proof of no write, and
no triage result authorizes retry. Unknown error strings are redacted. See
[triage limits and operator interpretation](slice-m13-s01w-mastodon-refusal-triage.md).

The selected triage card also shows current-attempt immutable Mastodon dispatch
intents and safe provider results. Intent is not proof of network delivery;
missing result and `uncertain` require reconciliation, not replay. A response
digest is not an attributable business outcome. Legacy absence remains unknown.
See [dispatch checkpoint semantics](slice-m13-s01x-mastodon-dispatch-checkpoints.md).

The same card shows current-attempt read-only recovery observations linked to an
uncertain dispatch/result. A unique candidate is a heuristic provider source
claim, not independent confirmation; no match is not proof of absence, and a
failed read has unknown counts. These records alone cannot unblock publishing
or authorize replay. Operator-requested worker reads for recorded uncertain
results are now available in the triage card. Operators can also record a
digest-bound attribution judgment as immutable canonical evidence, without
accepting publication success or clearing the guard. Expired unanswered intents
can now be explicitly quarantined with immutable local gap provenance; this
neither fabricates a provider result nor enables missing-result recovery reads
yet. See [gap quarantine](slice-m13-s01ac-mastodon-dispatch-gap-quarantine.md).
Explicit human acceptance can verify a result-bound attributed status and
atomically materialize historical publication success, never a new POST or
permission change. See
[verified publication acceptance](slice-m13-s01ab-mastodon-verified-publication-acceptance.md),
[operator recovery attribution](slice-m13-s01aa-mastodon-recovery-attribution.md),
[operator recovery reads](slice-m13-s01z-mastodon-operator-recovery-reads.md) and
[reconciliation observations and limits](slice-m13-s01y-mastodon-reconciliation-observations.md).

For the existing billed public-read tool, **View billed-tool admission history
and refusal diagnostics** opens a read-only, paginated history. Historical
decisions and policy/accounting provenance are shown separately from current
call/reservation state. It exposes no replay, cancellation or execution controls.
See [admission diagnostics](slice-m13-s01l-admission-diagnostics.md).

Enter an audit reason, select **Review pause** or **Review resume**, inspect the
application and capability, then confirm. The pause applies to every action
type under that capability in this application. It holds newly claimed actions;
already-running actions require reconciliation. Registered shutdown-safe
actions can still stop provider delivery.

Only an authenticated human can resume. Resume carries the request ID of the
pause record the operator reviewed. If a newer incident records another pause
before confirmation, Lantern refuses the stale resume with `409 StaleKillControl`.
Refresh and review the newer incident before attempting recovery.

For a network failure, server failure, invalid success response, or other
ambiguous outcome, **Retry saved request** retains the exact command and request
ID. An identical retry replays its recorded result; it never reapplies an old
resume over a newer pause. The dashboard refreshes current state after a
verified response. Do not interpret a replayed historical result as current
state.

## Interpret a research projection receipt

Billed-call diagnostics now include an immutable UnifAPI cost-to-evidence
receipt after successful projection. It preserves one settled batch cost,
paired canonical evidence/observation IDs and digests, and skipped-result count.
Do not sum the same call cost per link or treat source claims as verified facts.
Zero usable results still cost money. A missing receipt means projection is
unverified or incomplete, not provider inactivity or permission to replay.
The receipt grants no dispatch, release or approval authority. See
[cost-to-evidence receipts](slice-m13-s01r-billed-research-evidence-receipts.md).

## Record and review a policy draft

In **Autonomy → Author a policy draft**, choose the level, risk, audiences,
evidence requirements, effective/expiry UTC timestamps, and audit reason.
Defaults are proposal-only, reversible-only and zero spend. Money is integer
USD micros: `1000000` means USD 1. Optional time windows accept the canonical
JSON format shown in the field; overnight windows must be split in two.
Configured rolling ceilings now fail closed in the evaluator: without a trusted
accounting snapshot, previews and simulations return `deny` with
`rolling_spend_unavailable`, even for a zero-spend proposal. Production services
now supply canonical billed-tool snapshots when attribution is complete; other
action kinds and unclassified exposure still refuse. Human approval cannot turn that
evaluation into an authorization; activating a policy does not create accounting.
See [the rolling-spend slice](slice-m13-s01g-rolling-spend-evaluation.md) for
snapshot validation and the remaining ledger/dispatch work.
M13-S01h now records canonical billed-tool cost identities before dispatch, but
does not itself enforce a rolling ceiling. M13-S01i consumes those identities in authoritative rolling snapshots for previews
and simulations. Unattributed historical calls cannot gain
fresh execution authority; they are not automatically remapped using today's
policy. See [cost attribution and migration behavior](slice-m13-s01h-billed-tool-cost-attribution.md).
See [rolling accounting rules and limitations](slice-m13-s01i-billed-tool-rolling-spend.md)
before interpreting a checked preview as evidence of accounting readiness.
M13-S01j excludes newly classified Eve model costs from billed-tool rolling
ceilings while retaining them in monthly budget totals. Legacy and manual costs
are not inferred from names and can still make a preview unavailable. See
[model-cost upgrade behavior](slice-m13-s01j-model-cost-classification.md).

Choose **Review draft** to compare the proposed body against the currently
displayed active policy, then **Confirm draft**. Edits require a new review.
Recording a draft never activates authority. Activation and retirement have a
separate reviewed control (below).

If the outcome is unknown, **Retry saved draft request** preserves the exact
body and UUID. The editor stays locked until the request is resolved. A verified
replay can describe a draft that was subsequently activated or retired; the
dashboard refreshes history rather than treating the replay as current state.
The saved request is held in this page session, not persisted across reloads.
The review shows its UUID and **Saved command for recovery** exposes the exact
canonical command. Copy it before leaving an unresolved request if you need
manual recovery after a reload; do not regenerate the UUID.

## Preview the current active policy

Enter a proposed impact class (read-only, draft or external mutation), risk,
reversibility, spend and audience, then choose
**Evaluate current policy**. This uses the current active policy and server
clock, application controls, capability pause and global emergency stop.
It is not a simulation of the unsaved or recorded draft. The result includes
the evaluated revision ID and deterministic reasons.

The UI deliberately supplies no evidence: minimum evidence requirements may
refuse the proposal. It creates no approval, reservation, action, policy revision
or command-ledger row. Even `authorize_without_approval` is advisory preview
output, never execution permission. The billed public-read dispatch performs its
own atomic check; other action profiles and dispatch evidence hydration remain
separate work.

During an unresolved draft save, editing stays locked to prevent duplicate
recording. Read-only current-policy previews remain available and do not change
the saved draft request or UUID. The page explicitly warns that the draft may
already exist; inspect history before considering another recording.

## Use the policy API

The authenticated Lantern API is mounted at
`/api/applications/:applicationId/capability-autonomy`. Reads require a Lantern
operator session; writes additionally require a configured trusted `Origin`.
Payload uses its authenticated, same-origin command relay, with the operator
identity supplied by the server. It does not write policy tables directly.

| Method and relative path                            | Purpose                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /current?capability=…&actionType=…`            | Current exact-tuple policy and capability pause                     |
| `GET /revisions?capability=…&actionType=…&limit=50` | Scoped policy history                                               |
| `GET /revisions/:revisionId`                        | Scoped immutable revision                                           |
| `POST /revisions`                                   | Validate and record a policy draft                                  |
| `POST /revisions/:revisionId/activate`              | Activate with `expectedActiveRevisionId` and human authority checks |
| `POST /revisions/:revisionId/retire`                | Retire a revision                                                   |
| `POST /preview`                                     | Evaluate at the server clock; no dispatch or budget reservation     |
| `POST /revisions/:revisionId/simulate`              | Compare a pinned saved draft with current policy; advisory only     |
| `PUT /capabilities/:capability/kill`                | Pause or resume a capability                                        |

State-changing writes require an audit reason and stable UUID `requestId`. Read-only
POST previews/simulations still require the trusted origin and authenticated
operator. Resume also
requires `expectedKillRequestId`, copied from the current pause record, or
explicit `null` when no record exists. A resume request body looks like:

```json
{
  "requestId": "11111111-1111-4111-8111-111111111111",
  "killed": false,
  "expectedKillRequestId": "22222222-2222-4222-8222-222222222222",
  "reason": "Incident reconciled and recovery reviewed"
}
```

Pause requests may omit `expectedKillRequestId`; safety downgrades remain
immediate. Policy activation uses its existing active-revision compare-and-set.
Authority increases require a human, and previews never grant authority.
Preview and draft-simulation evidence is now UUID-only: supply, for example,
`[{"id":"66666666-6666-4666-8666-666666666666"}]`, never `observedAt`.
Lantern resolves canonical public records in the scoped policy/accounting read
transaction. Records must match the application's company, exist in the read
snapshot, have creation/observation timestamps no later than the server clock,
not be expired, and have a verified content
digest. Missing, foreign, private and ineligible references share an unavailable
diagnostic; any unavailable reference denies the preview even if the policy's
minimum count is met. A missing hydration snapshot also denies nonempty requests.
Malformed/corrupt canonical metadata fails closed as an unexpected invariant
error, not an authorization. Canonical records older than the policy's age
limit retain the existing evidence-stale approval requirement.

The simulation displays canonical IDs, timestamps, expiry and content digests,
never evidence bodies. Its readback is bound to the exact submitted ID set and
server clock. Internal/confidential/restricted records are deliberately excluded
until a sensitivity-aware authorization contract exists. Public source claims
are not proof of truth or action relevance; these snapshots remain advisory,
historical eligibility diagnostics and do not grant dispatch permission. See
[M13-S01s](slice-m13-s01s-canonical-autonomy-evidence.md).

Canonical Payload commands are `capability_autonomy.draft.create`,
`capability_autonomy.revision.activate`, `capability_autonomy.revision.retire`,
and `capability_autonomy.kill.set`. The read-only `capability_autonomy.preview`
relay also delegates to the existing current-policy evaluator. They use the same application service as
the API, with shared validation, isolation, audit and error classification.
Expected failures return `400` (invalid input), `403` (authority), `404`
(scoped record missing), `409` (stale state or request-ID conflict), or `422`
(lifecycle refusal). Unexpected persistence failures are logged and do not
authorize execution.

## Verification and follow-ons

### Preview a recorded Mastodon action

On an application's Autonomy page, select one of the latest 20 recorded Mastodon
action identities and choose **Evaluate recorded action policy**. Lantern verifies
the pinned request SHA and exact immutable export revision, then derives profile
`mastodon_public_text_v1`: capability `social.publication.publish.mastodon`, action
type `publish_status`, risk class 4, public audience of unknown size, irreversible
mutation and no ad-spend instruction. Source evidence IDs come only from the
canonical revision and use the public-only hydration boundary above. No ad-spend
instruction is not a claim of zero total execution cost.

API: `POST /api/applications/:applicationId/capability-autonomy/actions/:actionId/preview`
with `{"expectedRequestSha256":"<the recorded request digest>"}`. The signed
Payload command is `capability_autonomy.external_action.preview` with the same
`applicationId`, `actionId` and `input`. Caller-supplied descriptors are rejected.
Other capabilities return 422; a stale request pin returns 409; missing/foreign
records return 404; canonical corruption fails closed as an unexpected error.

The result is an advisory historical policy snapshot. It does not verify current
connection grants, campaign/content readiness, schedule or provider state; it
does not create approval, reserve money or publish. Existing execution-level
policies require reversible actions, so this irreversible profile cannot earn
approval-free execution through those policies. See
[M13-S01t](slice-m13-s01t-action-bound-mastodon-policy-preview.md).

The real-PostgreSQL mounted-application tests exercise the production router
registration, authentication gate, trusted-origin gate, signed Payload relay,
audited actor attribution, all four command families, platform-stop previews,
scope isolation, stale resumes, concurrent resumes and historical replay.
UI tests cover reviewed confirmation, duplicate suppression, ambiguous retries,
malformed outcomes, refreshed refusals, stale props and recorded constraints.

M13-S01d adds guided draft recording and read-only current-policy previews;
UI interaction tests cover malformed policies/responses, exact scope, duplicate
suppression and stable retry. Mounted PostgreSQL relay tests check preview
refusals, server-clock ownership, current policy identity and unchanged command
ledger state. These are local tests, not proof of a live deployment.

## Activate or retire a reviewed policy

M13-S01e adds **Activate or retire a policy** for the selected exact application,
capability and action type. Choose a draft from the displayed latest 50 revisions,
or retire the current active revision. Enter an audit reason and choose
**Review revision change**. Inspect the target ID/version/digest, before/after
policy and server-computed authority increases before confirming. Increases
require human authorization; the service remains authoritative.

Activation is bound to the reviewed active revision (including no active revision).
Changed state blocks initial confirmation and is also rejected atomically by the
service. Retirement targets only the reviewed active ID, never its replacement,
and does not restore a predecessor. Draft retirement remains available via API.

An unknown outcome locks edits: **Retry saved revision request** resends the exact
command and UUID, even if the displayed state changed. A verified historical
receipt is not current state; the workspace refreshes after verification.
If a later retry is refused, the earlier outcome remains unresolved until a
correlated receipt is recovered; the saved command stays available.
Copy **Saved revision command for recovery** before navigating away or reloading
an unresolved request. Page-session recovery is not durable browser storage.
These controls change stored policy only, not dispatch permission, budgets,
approvals or kill switches. Local interaction and PostgreSQL tests are not live
deployment proof.

## Compare a saved draft with current policy

M13-S01f adds **Simulate a saved draft**. Select a draft for the exact application,
capability and action type, choose a hypothetical impact/risk/audience, and enter
integer USD micros. Blank spend or audience size means undeclared, not zero.
Evidence defaults to `[]`; optional references use `id` and `observedAt` (UTC ISO
timestamp). References are hypothetical caller input, not hydrated or verified
Lantern evidence. Duplicate IDs are deduplicated; future-dated evidence cannot
inform the action. Insufficient or stale evidence produces a policy refusal.

Choose **Compare draft with current policy**. The result displays the same
server-clock action against current rules and **as if the draft were active**,
with reason codes, revision/digest identities, authority increases and compared
constraints. `authorize_without_approval` is only a counterfactual policy fit:
the result explicitly grants no dispatch permission. Rolling spend is not checked.
Existing budgets, approvals and stop controls remain authoritative. No draft is
activated, no approval/action is created, and no money or audit command is recorded.
Successful simulations emit scoped operational logs, not mutation audit records.

Changing inputs clears the result. Changes to the displayed active/draft identity
mark the result stale. A comparison is a snapshot at its displayed timestamp,
not an activation preview or a continuing grant; review activation separately.
The draft body is immutable, while the active-policy/application/capability
controls come from one PostgreSQL read snapshot. The global stop is separately
read once and fails closed if unavailable. Concurrent changes after those reads
must be checked by the separate activation/dispatch paths.

For `POST /revisions/:revisionId/simulate`, the input contains `requestId`,
`expectedPolicySha256`, and `proposal` (the existing preview body). The saved
draft determines the policy: arbitrary policy bodies and caller `requestedAt`
are rejected. The API returns `{ "result": … }`; the signed Payload command is
`capability_autonomy.draft.simulate`. The correlation UUID is not a mutation
ledger entry: rerunning simulation may read newer state and a newer server clock.
Expect `404` for missing/foreign/tuple-mismatched drafts,
`409 CapabilityAutonomySimulationConflict` for a digest mismatch
(`reason: draft_digest_mismatch`) or ambiguous active baseline
(`reason: ambiguous_active_policy`), `422` for an already active/retired revision, and `400` for invalid
input. Expired/not-yet-effective drafts may be simulated but cannot pass the
corresponding time constraints. Local tests prove state preservation, not live
production readiness.

The reviewed billed public-read profile now uses persisted dispatch admission
with authoritative rolling spend. Other action profiles and provider-mutation
evidence hydration remain future work. The global emergency stop remains
operated through the trusted-host CLI.

## Recover unused billed-tool funds

Start at **View held billed-tool recovery queue** in the Autonomy workspace.
This shows held calls even without admission history and includes unattached
preparing reservations. **Review unused reservation** pre-fills the eligible
call's ID in the existing recovery form; opening the link makes no request.
Executing, ambiguous, settling, preparing, legacy and unsupported calls remain
read-only. Restart at **Back to oldest held calls** to revisit newly changed
holds before a cursor. The call-centric queue is not a complete budget ledger
or a provider-reconciliation tool. See
[held-call discovery](slice-m13-s01n-held-billed-tool-recovery-queue.md).

The admission-history workspace now includes **Recover an unused billed-tool
reservation**. Enter the canonical call UUID, preview its current state, review
the held estimate/reservation, enter an audit reason and explicitly confirm.
Only authorized, unexecuted UnifAPI public-read calls with canonical held funds
qualify. Executing or ambiguous calls cannot be released, regardless of historical
admission decisions. Recovery never runs a provider, resumes an application/run,
or changes policy, approvals or stop controls.

Unknown responses retain the exact request UUID and command. Retry that saved
request; copy the displayed command before leaving the mounted page. A verified
receipt proves the historical accounting release, not current dispatch authority.
See [the recovery slice](slice-m13-s01m-unexecuted-billed-tool-recovery.md) for
atomicity, typed refusals and limitations.

Use **Read recovery receipts** from the held-call queue, or **Look up a saved
recovery request receipt** from the recovery form, to independently read back an
exact request ID. Compare its call/reservation, actor, reason and snapshot with
the saved command. A missing receipt is not proof of failure or safe replay;
an unavailable read is an error, not an empty history. This history never sends
a command and does not persist or reconstruct your saved request. See
[receipt readback](slice-m13-s01o-recovery-receipt-history.md).

Choose **Call diagnostic checkpoints** from a held-call or receipt row to join
safe current accounting and historical admission/recovery facts for one call.
Attached and attributed holds are shown independently; missing records and
unknown costs are never treated as zero or no provider activity. Outcome bodies
and session text are excluded. This is read-only, not a complete transition
timeline or a reconciliation command. See
[call checkpoints](slice-m13-s01p-billed-call-diagnostic-checkpoints.md).

Draft simulation now shows **Current/Draft policy: ledger completeness** for
billed-tool rolling ceilings. Blocked reads identify unknown exposure or invalid
settlement with a total count and at most 25 scoped reservation IDs; truncation is
explicit. Complete diagnostic text is not an execution grant, and missing/error
diagnostics are not complete accounting. Do not reclassify or release unknown
costs from this view. See [ledger blockers](slice-m13-s01q-rolling-spend-completeness-diagnostics.md).
