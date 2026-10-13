# W02h — Interrupt a RunWisp-supervised canonical Eve run

Disposable Ubuntu proof only. Production persistence stays disabled and W02
remains open: this drill does not certify real-provider spend, production
queue delivery, native systemd deployment or ambiguous external mutations.

## Scope

Reuse the authenticated checkpoint fixture and its one-effect independent
assertion. RunWisp owns the actual Eve process; a same-UID Unix socket stops it
gracefully and starts a distinct replacement. PostgreSQL, supervisor and host
are colocated inside one latest-Ubuntu container with no published ports,
privileged mode or production/provider mounts. Desired fixture fleet rows
live in its owned PostgreSQL and generate TOML through the existing renderer.
Secrets live in mode-0600 files, not generated TOML or daemon arguments.

The canonical caller uses the production Eve HTTP client, host interpreter,
run/binding/budget stores and worker/audit path. Queue delivery remains a
deterministic fixture port; the model is free deterministic mock usage, not
provider-cost evidence. Never create a replacement session, resend a turn,
unlock workflow rows or force terminal runs back into the queue.

## Adverse-case matrix

| Case                                                               | Required result                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------------- |
| Wrong platform/database/owner/nonce or retained seed               | Refuse before adopting state                                |
| Missing/wrong Eve auth                                             | Typed401 before and after replacement                       |
| Same process ID, crash/unknown stop or missing running replacement | Failed supervisor proof                                     |
| Missing bound session or ambiguous creation                        | Refuse; no replacement                                      |
| Lost stream with known session                                     | Continue original session only under canonical retry policy |
| Duplicate effect/result/reservation, scope drift or absent audit   | Failed canonical proof                                      |
| Failed daemon/log/database cleanup                                 | Failed process result; never silently accepted              |

## Reproduce

```bash
docker build --target build -t lantern-w02h-release:local .
docker build --pull -f deploy/docker/Dockerfile.native-recovery \
  -t lantern-w02h-ubuntu:local .
docker run --name lantern-w02h-ubuntu --label lantern.fixture=w02h-ubuntu \
  lantern-w02h-ubuntu:local
```

Use a fresh owned container. Retain its report/log paths and copy evidence
before cleanup. The nonce-bound seed refuses arbitrary test-named databases.
This is one supervisor process, not per-role systemd or Compose services.

Implementation is locally accepted at `8ff4f4c`; production persistence remains
disabled and W02 remains open.

## Verified shutdown seam and review decisions

RunWisp's outer command shell must exec a shell-quoted launcher path. The shared
production launcher now execs the compiled Eve server, with explicit role and
loopback/port environment, and refuses a missing build. The fixture uses that
same launcher and a private role directory mapping, not a surrogate launcher.

Four exploratory runs failed (one missing fixture company, then CLI-tree signal
exits). A SIGINT experiment also failed and was removed. Direct compiled-server
supervision subsequently passed, including the exact shared launcher: original stop
exit `143`, distinct replacement, authenticated original session, one checkpoint
effect, completed canonical binding/run, one settled reservation, one result and
scoped audit. Usage/cost are synthetic zero; this is not real-provider evidence.
The initial canonical consumer completed across replacement; this does not prove
production queue redelivery or a Lantern worker-process restart.

Initial OCR completed all five selected files with six findings. Verified fixes
cover invalid session-hook errors, root diagnostics, decoded entrypoint identity,
conservative secret classification and literal shell path quoting. The suggestion
to ignore retained-log timeouts was rejected: shutdown logs are required evidence,
so unavailable/incomplete log collection must fail the drill. Excluded Docker,
documentation and tests were inspected locally. Later corrections preserve primary
and logging failures through cleanup, reject missing session-hook identity without
fresh creation, resolve repository paths independently of cwd and reject role-key
traversal. The RunWisp client owns/disposes its default connection pool; injected
pools remain caller-owned even if its options are mutated.

Build exposed a stale generated fleet seed. Generation remains explicit; build and
quality now use read-only `--check` for all three artifacts. Drift/missing-file tests
prove that checking cannot silently correct stale bootstrap state. The initial
stale build and later Knip failure remain in the validation rerun chain; neither
was acceptance.

## Accepted local evidence

Accepted runtime/tooling source: `8ff4f4c1454613b8383766baf99be3e7bfcf645a`.
The documentation closeout does not change that tested snapshot.

- Latest actual fixture: Ubuntu **26.04.1 LTS**, Node **26.11.1**, PostgreSQL 18,
  RunWisp **1.5.1**, Eve **0.77.0**, colocated in one unprivileged-container
  process environment (root only seeds PostgreSQL, then runs as `lantern`).
  No published ports, provider credentials, host mounts or systemd claim.
- The exact committed source passed with original session, distinct RunWisp
  replacement, original stop exit `143`, clean retained shutdown log, one effect,
  completed run/binding, one settled synthetic-zero ledger, one result and scoped
  `run.started`/`run.completed` audit. Credential files remained mode 0600.
- Focused final selection: **85 passed**. The full build passed in **75.2s**;
  PostgreSQL **531 passed / 77 files / zero skips** in **127.0s**;
  quality **4,160 passed / 103 explicitly expected skips**, plus **23 strict VCR
  passed**, in **231.4s**. Coverage: **86.85% statements, 80.91% branches,
  85.31% functions, 88.05% lines**.
- Configured OCR provider/model were preserved. Incomplete budget-limited reviews
  were resumed on unchanged inputs; verified findings were fixed and correction
  ranges reviewed. Final correction coverage is clean and complete. The combined
  final report says **`status: passed`, `acceptance: true`**.

Private artifacts (retained; generated source and credentials are not committed):

- `.lantern-dev/validation-suite-e0fc6f89-58a8-4ddc-ac87-3786c9a603c2/report.json`
- `.lantern-dev/review-062edc9b-5b9c-470a-bbc5-f05333058ded/report.json`
- `.lantern-dev/w02h-native-final-source/` (latest actual Ubuntu report/effects/logs)
- `.lantern-dev/w02h-ubuntu-release.txt`; image digest
  `ubuntu@sha256:da6fc2be547864451aa253836dd926da33623312df4a9a243e35dc877c378a78`

A raw restart report alone is insufficient: outer database cleanup can fail after
the host report is written. Require successful process exit and the combined
validation/review evidence too. A waiting underlying Workflow session can still
have a running Workflow run while the canonical Lantern turn/run is completed.

Delivery wave remains **1/8 (12.5%)**; production release gates remain **0/6**.
These are scoped readiness measures, not a whole-project completion estimate.

## Follow-on — W02i real queue delivery and native cancellation

The proposal below was split into bounded outcomes. [W02i](slice-w02i-real-queue-recovery.md#accepted-evidence)
now locally proves real atomic queue admission, separate-worker crash recovery,
original retry/session identity, nonzero synthetic accounting and pre-dispatch
cancellation at `7a33beb`. Native late-result cancellation and budget refusal are
W02j; native unknown-session/foreign-scope permutations follow as W02k. Neither
this split nor local acceptance closes W02 or enables production persistence.

Build one coherent native worker-lifecycle proof on the existing disposable Ubuntu
host. Reuse the shared launcher, private bootstrap/nonce guard, authenticated
checkpoint fixture and independent canonical assertions.

1. Replace the deterministic queue port with actual pg-boss and the production
   atomic enqueue/coordinator seam. Do not seed `agent_runs` directly for admission.
2. Run the canonical Lantern worker in a separate process, interrupt it after the
   known session/effect checkpoint, then let a fresh worker consume the retained
   original job. Prove original run/session, one effect, one reservation/settlement,
   one result and complete scoped audit; never resend the turn or unlock Workflow.
3. Add native cancellation before dispatch and while the provider work is in
   flight. Preserve any completed output and settled accounting; do not revive
   cancelled/dead-lettered state or automatically replay ambiguous mutations.
4. Include unknown session creation, foreign scope, exhausted budget and retained
   retry-identity refusals. Use explicit synthetic nonzero usage to exercise ledger
   math, but do not claim real-provider cost or authorize production writes.

Exit: actual queue and worker-process recovery/cancellation are independently
observed, focused tests plus configured OCR and complete stable gates pass, and
remaining W02/live-provider/systemd authority gaps are stated explicitly. Keep
production persistence disabled until W02's full exit is earned.
