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
| Failed daemon/log/database cleanup                                 | Failed retained report; never silently accepted             |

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

Implementation and acceptance are in progress.

## Verified shutdown seam and review decisions

RunWisp's outer command shell must exec a shell-quoted launcher path. The shared
production launcher now execs the compiled Eve server, with explicit role and
loopback/port environment, and refuses a missing build. The fixture uses that
same launcher and a private role directory mapping, not a surrogate launcher.

Four exploratory runs failed (one missing fixture company, then CLI-tree signal
exits). A SIGINT experiment also failed and was removed. Direct compiled-server
supervision passed twice, including the exact shared launcher: original stop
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
documentation and tests were inspected locally. Correction review and complete
stable validation remain required before acceptance.
