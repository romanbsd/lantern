# W02j — native late-result cancellation and budget refusal

Status: locally accepted at `ce7b999f8f0359f2fa4797ac0957b0f0f865bfda`.
No live spending or production enablement. Documentation closeout does not change
that tested runtime snapshot.

Use the existing fresh Ubuntu same-host bootstrap, real pg-boss admission and
separate fixture worker with production runtime/host/store/budget/audit adapters.
A fixture-only IPC barrier holds the handler after Eve output and settlement are
durable, before canonical completion. Cancel through `AgentRunCoordinator`, then
release exactly that run. No new turn, job unlocking or forced state transition.

| Adverse case                           | Independent expectation                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------- |
| Cancellation after provider completion | Cancelled run/job retain original session/output and one result/settlement         |
| Accounting                             | Positive synthetic cost equals one micro per token; no provider spend              |
| Late output                            | One `cancelledAfterExecution` result and scoped cancellation audit                 |
| Malformed/foreign release              | Refuse or ignore without releasing the owned barrier                               |
| Barrier timeout/cleanup                | Fail proof, retain primary/cleanup failures; never certify partial evidence        |
| Exhausted separate application         | Budget refusal before HTTP dispatch; no session/reservation/effect                 |
| Budget denial retry                    | Terminal canonical refusal, no retry that mislabels it as unknown session creation |
| Actual database/transport failure      | Still retryable; do not classify all exceptions as policy denials                  |

Run configured OCR on committed source, fix verified findings in batches, then
stable build → real PostgreSQL → quality. Exercise the actual Ubuntu container
and require successful exit plus independent domain, queue and effect assertions.
Native ambiguity and foreign-scope permutations remain W02k. Delivery targets
remain 1/8 (12.5%) and production gates 0/6 until their stated exits are earned.

## Run the owned fixture

Build the release-image prerequisite described in
[W02h](slice-w02h-runwisp-canonical-recovery.md), then:

```sh
docker build -f deploy/docker/Dockerfile.native-recovery \
  -t lantern-w02j-ubuntu:local .
docker run --name lantern-w02j-native lantern-w02j-ubuntu:local cancellation
```

The `queue` mode still runs the original worker-crash recovery scenario. Copy the
printed owned temporary directory's proof/logs before removing a test container.
The image has no published ports or provider credentials; all fixture processes
share the same Ubuntu host. A report without successful exit is not acceptance.

## Accepted evidence

The exact runtime source exited **0** on a fresh same-host Ubuntu fixture.
Cancellation was issued only after independent PostgreSQL checks established
completed Eve output and one settled reservation, while the canonical run was
still running. Releasing that original run retained cancelled run/job state,
original session/output, one `cancelledAfterExecution` result and scoped
`run.cancelled_after_execution` audit. Synthetic cost **1,036 micros** matched
one micro per input/output token; no provider spend occurred.

A separate zero-budget application produced a typed budget refusal in **one
attempt**, with no session binding attachment, reservation or additional effect.
The actual queue job completed handling while the canonical run stayed terminal
`dead_letter`; those states have different meanings. Owned-role Workflow IDs
were identical before/after refusal. There were **two underlying Workflow rows**
for the original session, not two Eve sessions: the initially overstrict one-row
assumption failed, was corrected, and is not accepted evidence.

Known `BudgetExceededError` refusals are non-retryable; generic database/transport
faults and forged error-shaped objects remain retryable. The refused run may have
an unbound intent record created before budget reservation; that is not evidence
of provider dispatch. Terminal refusal is not automatic replay authorization.

The completion barrier is armed for one validated run UUID only. Foreign releases
do not release it; timeout/IPC failure is non-retryable and cleans up its listener.
The 15-second hold is below the explicit 60-second cancellation lease; recovery
uses the shared 10-second baseline lease. Post-refusal effect evidence is parsed
and revalidated by the existing scoped validator, rejecting empty/foreign data.

The original native crash-recovery scenario also passed independently: original
job/session, one retry, distinct workers, one effect/result/settlement.

- Build **83.0s**; PostgreSQL **531 passed / 77 files / zero skips**, **131.5s**.
- Quality **4,174 passed / 103 expected skips**, plus **23 strict VCR passed**,
  **245.6s**. Coverage **86.85% statements, 80.91% branches, 85.31% functions,
  88.05% lines**.
- Final configured OCR: two correction files fully covered, zero findings and
  tool failures. Earlier full-range coverage and correction groups completed;
  verified findings were fixed in batches. Budget exhaustion and upstream
  `reasoning_content` HTTP 400 failures were retained, never counted clean.
  Documented single-file grouping recovered coverage without changing provider,
  model, effort, concurrency, timeout or per-invocation budget. Excluded tests,
  documentation and shell changes were also inspected locally.
- Combined stable certificate: **`status: passed`, `acceptance: true`**.

Private retained artifacts:

- `.lantern-dev/w02j-native-ce7b999/` — exact final native proof and logs.
- `.lantern-dev/w02j-recovery-regression-240603d/` — recovery regression proof.
- `.lantern-dev/w02j-ubuntu-release.txt` — actual OS release.
- `.lantern-dev/validation-suite-ca9a49e9-6d33-4dc0-85d8-68e6d2b81115/report.json`.
- `.lantern-dev/review-e0c32330-7085-4f23-b8ec-971ffea232c9/report.json`.

Owned test containers/database were removed after retaining evidence. The worker
still uses a fixture-specific capability bootstrap with production adapters;
this is not a full deployed-worker, systemd or live-provider certificate.

## Next slice — W02k native ambiguous creation and foreign scope refusal

This scope is now [locally accepted in W02k](slice-w02k-native-ambiguity.md#accepted-evidence).
[W02l deployed-worker bootstrap](slice-w02l-deployed-worker-bootstrap.md#current-local-delivery--2026-10-16)
is now locally exercised. W02 still needs its separately authorized operational
systemd/live-provider proof.
The numbered scope below records the original W02k plan, not remaining work.

1. Reuse the owned Ubuntu host, actual queue admission, native Eve and canonical
   stores. Introduce a fixture-only loopback response-loss boundary around a real
   session-creation request: the backend accepts it, but the canonical caller
   cannot establish its session pointer. Forward only the intended private host
   and credentials; never persist provider bodies or auth material.
2. Observe the original job's normal handling/retry without resending a turn or
   unlocking Workflow. Require deterministic ambiguous-creation refusal and one
   external creation/effect. Preserve unresolved accounting instead of inventing
   zero cost, treating absence as non-execution, or silently releasing authority
   to redispatch. Independently inspect backend state and transport counters.
3. Use a separately seeded application to attempt reads/cancellation of the
   original scoped run through authoritative services. Refuse before provider
   I/O, leave original job/session/output/accounting untouched, and keep all
   evidence/query predicates scoped. Do not forge private hydrated objects as a
   substitute for testing a real entry point.
4. Assert retained logical request/job identity, refusal audit, original and
   foreign state independently. Add missing/partial observation and cleanup
   failures, then configured OCR plus stable full acceptance gates.

Keep automatic reconciliation, live-provider spend, publishing, full deployed
worker bootstrap and systemd certification out of this bounded slice. W02k local
acceptance alone still does not grant production persistence or close W02's live
exit.
