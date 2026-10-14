# W02k — native ambiguous creation and foreign-scope refusal

Status: implementation in progress. Base: `805ab2b`.

Reuse the owned same-host Ubuntu fixture and actual pg-boss worker. First
complete a control run; then lose only the response to one real session creation
at a fixture-only loopback boundary. The worker must retry its original job and
refuse the unresolved intent without a second creation. Independently observe
the backend effect and Workflow state; retain the original held reservation.

| Adverse case                        | Required independent evidence                                                       |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| Accepted create response lost       | Exactly one forwarded create, backend session/effect, no canonical session pointer  |
| Normal queue retry                  | Original job/request, two attempts, terminal ambiguous refusal, no second dispatch  |
| Unknown actual cost                 | One positive reserved amount, no settlement/release invented                        |
| Foreign application get/cancel      | Null/typed not-found through coordinator; original run/job/binding/ledger unchanged |
| Missing/partial/foreign evidence    | Reject the proof, never certify absence as zero execution                           |
| Boundary failure or cleanup failure | Nonzero outcome; retain primary and cleanup faults                                  |

The boundary forwards only the owned loopback endpoint; request bodies and
credentials are never retained in proof or logs. No automatic reconciliation,
provider spending, publishing, systemd certification or production enablement.
Configured OCR and stable build → real PostgreSQL → quality remain required.
Readiness stays 1/8 delivery targets (12.5%) and 0/6 production gates.

## Run the owned proof

Use the release-image prerequisite documented in [W02h](slice-w02h-runwisp-canonical-recovery.md):

```sh
docker build -f deploy/docker/Dockerfile.native-recovery -t lantern-w02k-ubuntu:local .
docker run --name lantern-w02k-native lantern-w02k-ubuntu:local ambiguity
```

All processes share one latest-Ubuntu host with no published ports or provider
credentials. The existing control session completes first. A second, distinct
logical run receives the intentional response loss; its backend session is
identified independently from scoped effect and Workflow evidence, not attached
to the canonical intent or used to resume/reconcile it. The unknown pointer stays
`creating`. HTTP 2xx acceptance alone is insufficient: a drained response and
exactly one new, scoped backend effect/session must also be present.

The foreign application is seeded separately. Its read returns null and its
cancellation raises the coordinator's typed not-found error. A before/after
snapshot compares the full original queue row, run, binding, messages, ledger
and transport counters. No foreign run or budget record is created. These are
application-service isolation checks, not an HTTP authentication certificate.

Missing observations and cleanup faults fail closed. Earlier attempts rejected
incorrect fixture assumptions (`active` instead of `creating`, and 200-only
HTTP success); those failed attempts are not accepted evidence.
