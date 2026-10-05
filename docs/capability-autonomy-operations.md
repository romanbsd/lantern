# Review and control capability autonomy

Open **Applications → your application → Autonomy**, or choose **Review autonomy
and pause controls** on a Reliability card. Select an exact capability and
action type. The workspace shows application external-action controls, the
capability pause, the active policy, and the latest 50 policy revisions.

Policy evaluation currently supports previews. Full policy enforcement at
external-action dispatch and rolling spend accounting remain follow-ons.
Activating a policy does not bypass existing approvals, budgets, application
controls, capability pauses, or the [platform emergency stop](platform-emergency-stop-operations.md).

## Pause or resume a capability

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
| `PUT /capabilities/:capability/kill`                | Pause or resume a capability                                        |

All writes require an audit reason and stable UUID `requestId`. Resume also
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
Preview evidence is still caller-supplied and must not be treated as validated
dispatch evidence.

Canonical Payload commands are `capability_autonomy.draft.create`,
`capability_autonomy.revision.activate`, `capability_autonomy.revision.retire`,
and `capability_autonomy.kill.set`. They use the same application service as
the API, with shared validation, isolation, audit and error classification.
Expected failures return `400` (invalid input), `403` (authority), `404`
(scoped record missing), `409` (stale state or request-ID conflict), or `422`
(lifecycle refusal). Unexpected persistence failures are logged and do not
authorize execution.

## Verification and follow-ons

The real-PostgreSQL mounted-application tests exercise the production router
registration, authentication gate, trusted-origin gate, signed Payload relay,
audited actor attribution, all four command families, platform-stop previews,
scope isolation, stale resumes, concurrent resumes and historical replay.
UI tests cover reviewed confirmation, duplicate suppression, ambiguous retries,
malformed outcomes, refreshed refusals, stale props and recorded constraints.

Next: a guided policy-authoring and preview workflow, followed by persisted
policy evaluations at dispatch and authoritative rolling spend checks. The
global emergency stop remains operated through the trusted-host CLI.
