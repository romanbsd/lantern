# W02k — native ambiguous creation and foreign-scope refusal

Status: locally accepted at `c14a14bf4d7fd8e706c8e2b2dd6841a9b7c8984b`.
Base: `805ab2b`. Documentation closeout does not change the tested runtime.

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

## Accepted evidence

The exact accepted runtime exited **0** on a fresh latest-Ubuntu same-host
fixture. Its original logical request/job had **two attempts, one retry**, one
command and one accepted/drained backend creation. A distinct backend session
and exactly one new scoped effect were verified independently; the control
session had its own separate effect. The canonical pointer remained null and its
intent `creating`, while the run became `dead_letter` and queue handling completed.
These are distinct states, not an automatically reconciled success.

One **10,000-micro** reservation remains `reserved` with null actual cost. No
zero-cost settlement or release was invented. Retry/terminal refusal audits and
both failure messages were verified. A separately seeded application's get/cancel
were refused; full original run/job/binding/ledger/message and transport-counter
snapshots remained unchanged, with no foreign run or reservation created.

The native crash-recovery regression also passed: original session/job, one
redelivery to a distinct worker, one effect/result/settlement. The ambiguity
producer and worker now consistently use the 10-second baseline lease; only the
late-cancellation barrier uses the 60-second lease.

- Build **79.5s**; PostgreSQL **531 passed / 77 files / zero skips**, **116.6s**.
- Quality **4,183 passed / 103 expected skips**, plus **23 strict VCR passed**,
  **254.6s**. Coverage **86.85% statements, 80.91% branches, 85.31% functions,
  88.05% lines**; full configured thresholds remain enforced.
- Configured OCR fully covered the original three selected files. All five
  verified findings were corrected in one batch. Correction review fully
  covered two files, zero findings/tool failures; no provider/model overrides.
  Excluded tests, Dockerfile and documentation were inspected locally.
- Combined certificate: **`status: passed`, `acceptance: true`**.

Private artifacts:

- `.lantern-dev/w02k-native-c14a14b/` — exact final proof and native logs.
- `.lantern-dev/w02k-recovery-regression-e67369f/` — crash-recovery regression.
- `.lantern-dev/validation-suite-f005ba12-5b1e-49db-8565-481c2908d296/report.json`.
- `.lantern-dev/review-c64c443a-b2d9-4fed-b0f3-c0245f5f9017/report.json`.

The sandbox-blocked loopback test run was rerun with permission and passed;
it was not counted as a product failure or accepted evidence. Failed native
attempts remain distinguishable from the accepted run. Owned test containers
were removed after retaining proof; logs remain private.

## Next slice — W02l deployed-worker bootstrap

This is the historical implementation plan. See the [W02l local delivery](slice-w02l-deployed-worker-bootstrap.md#current-local-delivery--2026-10-16)
for actual-worker recovery, final test evidence and the remaining operational
boundary. Do not treat the plan below as another unimplemented fixture slice.

Replace the fixture-specific queue-worker bootstrap in the acceptance path with
the actual deployed worker entry point and its normal configuration, capability
registration, authoritative services, accounting and audit. Keep the owned
same-host Ubuntu/RunWisp/Eve host and synthetic model; do not introduce provider
credentials or enable production persistence globally.

1. Identify the minimum owned configuration/product pack needed for one real
   registered capability. Supply valid structured fixture output through native
   Eve, not a surrogate handler or forged hydrated run. Preserve normal policy
   and output validation; refuse missing/foreign configuration before dispatch.
2. Atomically admit one app-scoped request through the canonical coordinator,
   start the actual worker, interrupt it after a durable checkpoint and let the
   original job redeliver to a replacement. No new turn, unlocking, manual job
   transition or hidden fixture-only production switch.
3. Independently verify the original session/job, normalized consumed result,
   one effect/settlement/audit and clean lifecycle shutdown. Exercise another
   application's refusal without changing the original state. Record precisely
   which deployment paths are exercised and which are still unproven.
4. Add production-bootstrap regression/refusal tests; configured OCR and stable
   full gates remain required. Real systemd and explicitly authorized live-provider
   restart/spend proofs remain separate operational exits, not implied by W02l.

This addresses the remaining deployed-bootstrap gap instead of adding another
diagnostic-only permutation. W02 remains open until its operational exit is met.
