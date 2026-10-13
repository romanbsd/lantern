# W02i — real queue worker recovery

Status: locally accepted at `7a33beb05d90d2d38a27f39ae2df0186ee2c8b1e`;
production persistence remains disabled. The documentation closeout does not
change that tested runtime snapshot.

## Operator outcome

Exercise one disposable Ubuntu host containing PostgreSQL, pg-boss, RunWisp,
Eve, and separate Lantern worker processes. Atomically admit a canonical run,
kill its worker at a known persisted session/effect checkpoint, then allow a
replacement worker to consume the original expired job. No turn resubmission,
session replacement, queue unlocking, or forced run transition is permitted.

The fixture uses synthetic model tokens and nonzero pricing, not provider spend.
Production lease/polling defaults remain unchanged; the fixture explicitly uses
a ten-second lease and fast supervision. Pre-dispatch cancellation is part of
this proof; in-flight cancellation and native refusal permutations are W02j.

## Failure matrix

| Case                         | Required evidence                                                 |
| ---------------------------- | ----------------------------------------------------------------- |
| Crash after known checkpoint | SIGKILL original worker; distinct replacement PID                 |
| Queue redelivery             | Original job ID, exactly one retry, two canonical attempts        |
| Admission retry              | One command and job; same logical request returns original run    |
| Pre-dispatch cancellation    | Cancelled run/job; no Eve binding or reservation                  |
| Restarted Eve host           | Original authenticated session, one scoped effect                 |
| Completed accounting         | One settled reservation, positive synthetic cost matching binding |
| Completed output             | One canonical result and scoped completed audit                   |
| Wrong fixture database/nonce | Refusal before migrations or worker dispatch                      |
| Missing/partial evidence     | Failure, never acceptance from a status code alone                |
| Cleanup failure              | Nonzero exit retaining primary and cleanup failures               |

## Seams and reproduction

`AgentRunCoordinator` and `PostgresRunStore.createQueued` own admission;
`PgBossAgentTransport` owns queue delivery; `AgentWorkerRuntime` consumes it.
The worker uses the production Eve host, binding, budget and audit adapters.
`eve-native-queue-drill.mjs` orchestrates only the owned test process lifecycle.

```sh
docker build -f deploy/docker/Dockerfile.native-recovery \
  -t lantern-w02i-ubuntu:local .
docker run --name lantern-w02i-native lantern-w02i-ubuntu:local queue
```

The release-image build prerequisite and same-host boundary are documented in
[W02h](slice-w02h-runwisp-canonical-recovery.md). Logs, effects and reports stay
inside the owned temporary directory printed by the drill; copy evidence before
removing the container. Credentials travel over private IPC/environment, never
command-line arguments or generated ordinary configuration.

## Acceptance

Require successful container/process exit, independent queue/domain/effect
assertions, focused regressions, complete configured OCR coverage and the stable
build → real PostgreSQL → quality certificate. A fixture report alone is not a
release gate. W02 remains open for in-flight cancellation, native ambiguity and
budget refusals, live-provider evidence and actual systemd deployment.

Delivery wave remains 1/8 (12.5%); production gates remain 0/6. This slice does
not imply a change in overall company feature completeness.

## Accepted evidence

The latest fresh same-host Ubuntu 26.04.1 LTS container exited **0**. Actual
pg-boss atomic admission retained one job/command, one retry and two worker
attempts. The original worker was killed with SIGKILL; its distinct replacement
reattached the original authenticated Eve session. RunWisp independently replaced
the Eve process with original shutdown exit 143. Exactly one effect, canonical
result, settled reservation and completed scoped audit remained. Synthetic cost
was **1,036 micros**, independently checked against one micro per input/output
token, not merely copied from the binding. Pre-dispatch cancellation retained
cancelled run/job state and never created a binding or reservation. A mistyped
fixture mode exited **64** before PostgreSQL seeding.

This is the real production runtime/queue/store/host adapter path with a synthetic
capability registered by a fixture-specific subprocess, not the full deployed
worker bootstrap, systemd service or billable-provider certificate.

- Full build: **205.2s**.
- Real PostgreSQL: **531 passed / 77 files / zero skips**, **140.4s**.
- Quality: **4,167 passed / 103 expected skips**, plus **23 strict VCR passed**,
  **299.9s**. Coverage: **86.85% statements, 80.91% branches, 85.31% functions,
  88.05% lines**.
- Complete final correction review: **three source files, zero findings, zero
  tool failures**. Configured provider/model were unchanged. Earlier budget-limited
  reports were resumed on unchanged inputs; completed findings were verified and
  corrected in batches. Tests, Docker configuration and docs were inspected locally.
- Combined certificate: **`status: passed`, `acceptance: true`**.

Private retained artifacts:

- `.lantern-dev/w02i-native-7a33beb/` — exact final runtime proof/logs/effect.
- `.lantern-dev/w02i-ubuntu-release.txt` — actual OS release.
- `.lantern-dev/validation-suite-4b9f4e1d-85a0-4982-a5ee-0d6b67a50747/report.json`.
- `.lantern-dev/review-f617d729-5ba5-489d-9c66-1acb06aea243/report.json`.

OCR's proposed camelCase SQL change was rejected: installed pg-boss `dist/plans.js`
defines `retry_count`, and multiple actual PostgreSQL proofs executed that query.
The API projects it as `retryCount`; those are different interfaces. Fixture helpers
remain intentionally shared in the existing native module; queue-worker failures
now retain their own event identity. Cleanup aggregates startup/runtime/pool faults,
and missing credentials, remote URLs and malformed private IPC refuse before a pool
opens. No real provider credentials or spend were used. Owned test containers and
the validation database were removed after retaining evidence.

## Next slice — W02j native late-result cancellation and budget refusal

This follow-on is now [locally accepted at `ce7b999`](slice-w02j-native-cancellation.md#accepted-evidence).
The historical proposal below is retained for traceability; the current next
slice is W02k in that document. W02 and production enablement remain open/gated.

1. Reuse the owned Ubuntu bootstrap, real atomic queue admission and separate
   worker. Add a fixture-only barrier after Eve has durably completed/settled its
   output but before the handler returns to `AgentWorkerRuntime`. Do not duplicate
   production cancellation or accounting policy in the fixture.
2. Cancel that original scoped run/job through `AgentRunCoordinator`, then release
   the completed handler. Assert cancelled state survives while output, one
   `cancelledAfterExecution` result, original session, settled nonzero cost and
   `run.cancelled_after_execution` audit are retained. No resend, unlock, new run,
   second effect or terminal-state resurrection is allowed.
3. Exercise an independently admitted budget-exhausted application before provider
   dispatch. Assert the actual deterministic refusal, no Eve session/effect and
   correct reservation state; do not infer success from an HTTP status or log alone.
4. Test malformed barriers, retained retry identity and cleanup faults, then run
   configured OCR and stable full gates on the exact committed source.

Keep unknown-session-creation/native ambiguity and foreign-scope permutations as
the subsequent W02k outcome: they require different interruption/reconciliation
barriers. W02j must not grow into live-provider spending or systemd certification.
Production persistence stays disabled until the full W02 exit is independently
earned.
