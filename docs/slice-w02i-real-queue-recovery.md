# W02i — real queue worker recovery

Status: implementation in progress; production persistence remains disabled.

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
