# W02l — actual deployed-worker bootstrap

Status: implementation in progress. Base: `4f6a16d`. Shared board task 16.

Use the normal `packages/agent-runtime/dist/worker.js` process, normal marketing
registration/result processing and owned same-host Ubuntu/PostgreSQL/RunWisp/Eve.
Only the native model/tool response is synthetic. Do not replace the handler,
weaken grants or grant live spending/deployment authority.

| Adverse case                         | Independent expected evidence                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| Incomplete/invalid Basic credentials | Startup refuses before provider I/O; no credentials in logs/config URLs                            |
| Authenticated native host            | Actual worker passes configured auth; anonymous/wrong credentials still refused                    |
| Worker interrupted after checkpoint  | Original queued job redelivers, original session/effect retained                                   |
| Structured result                    | Normal AgentResult parser/consumer succeeds; independent expected payload, no raw surrogate output |
| Accounting                           | One positive synthetic settlement, token arithmetic checked, no provider spending                  |
| Foreign scope                        | Authoritative coordinator refuses get/cancel, original state unchanged                             |
| Missing proof or cleanup fault       | Nonzero proof; retain primary and cleanup failures                                                 |

Prepare configuration and regression tests before implementation. Run native
Ubuntu proof, configured committed-range OCR, then stable build → real PostgreSQL
→ quality. This does not certify actual systemd or live provider operation.

## Configuration and proof boundaries

The worker accepts `LANTERN_EVE_HTTP_USERNAME` and `LANTERN_EVE_HTTP_PASSWORD`
together, including their private `_FILE` variants. Empty optional values mean
unconfigured; partial/invalid pairs refuse startup. Non-loopback Basic credentials
require HTTPS. This configures a trusted fleet service identity on the client,
not server authentication or application connection credentials. Configure host
authentication separately; application/run scope and tool grants remain enforced.

`LANTERN_AGENT_QUEUE_LEASE_SECONDS` optionally selects a 10–86400 second lease;
absence preserves the pg-boss default. A lease must exceed normal work duration.
The owned proof uses 10 seconds on producer and deployed worker. Production's
normal 60-second supervision remains intact; its redelivery observation has an
explicit 150-second fixture deadline instead of unlocking jobs or accelerating
production maintenance.

The synthetic native host uses a granted read-tool name only to record an owned
checkpoint and returns the independently expected canonical AgentResult through
Eve's `eve__reply` protocol. This is not a real Mnemon/tool implementation proof.
The deployed worker uses its normal strategy registration, schema validation,
result processor, delegation, accounting/audit, projectors and health/shutdown
entrypoints. No fixture handler or credentials are injected into production code.

```sh
docker build -f deploy/docker/Dockerfile.native-recovery -t lantern-w02l-ubuntu:local .
docker run --name lantern-w02l-native lantern-w02l-ubuntu:local deployed
```

Use the W02h release-image prerequisite. All fixture processes share one owned
latest-Ubuntu host, with no published ports or provider credentials. Observe
actual PostgreSQL/queue/effect/result evidence and exit zero; readiness alone is
not acceptance. Earlier readiness-route, raw-text structured-output and too-short
supervision-wait failures are retained, never counted as passing proof.
