# W02l — actual deployed-worker bootstrap

Status: implemented; acceptance blocked by incomplete configured OCR. Base:
`4f6a16d`. Shared board task 16. Do not merge or enable production from this status.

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

The queue producer owns lease configuration. The owned proof creates a queue with
a 10-second lease; the actual worker adopts that queue with its normal defaults,
without an additional production lease knob. Production's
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

## Review disposition and outstanding gate

The initial range `4f6a16d..33c0cd4` reached six of eight native-selected files
after unchanged resumes. The last pair made zero progress at the bounded budget.
Documented single-file recovery also failed on its first file at approximately
1.1 million tokens. These are failed/incomplete reports, not clean review.
Provider/model and prescribed effort/concurrency/timeout remained configured.
Stop repeating the zero-progress loop; preserve artifacts and resolve the review
tool/budget problem explicitly before acceptance.

Verified corrections:

- Share the owned health host/port between worker environment and readiness URL;
  parallel drills own different Docker hosts, so a fixed unpublished port is safe.
- Guard missing progress response IDs and assert the intended refusal error.
- Reject whitespace-only usernames; preserve exact nonblank credentials rather
  than silently changing the configured Basic identity.
- Explain why the fixture ignores legacy text and uses only `eve__reply`.
- Remove the unnecessary production worker lease override. The producer creates
  the fixture queue and the worker adopts it; there is no second lease authority.

Other findings verified against source rather than applied mechanically:

- `validateNativeQueueWorkerConfig` rejects an unset/foreign database before
  spawn; the coordinator resolves that same required environment URL. An
  `undefined` child database cannot reach dispatch through this launch path.
- `AgentRunCoordinator.get` explicitly returns `Promise<Run | null>`; preserve
  the exact foreign-scope contract instead of accepting any falsy value.
- Missing/foreign checkpoint effects fail independent harness assertions. A
  model reply alone cannot pass; do not replace that independent evidence with
  model-side success reporting.
- Basic plaintext permits only literal `127.0.0.1`/`[::1]` (URL-normalized).
  `localhost`/other DNS names require HTTPS. This refusal is intentional.
- The snapshot contains exactly one run-bound reservation and original job;
  messages are ordered. Completed-job state is checked before the comparison.
  Retain the foreign fixture row as private proof until the owned host is removed.
- The two tiny tool definitions already share `checkpointFixtureEffect`; a
  second factory for the wrappers would not simplify the checkpoint contract.
- Legacy restart mode still permits text deliberately. Deployed mode separately
  requires `marketing.strategy` and the exact canonical result, so omitting an
  expected payload cannot make a raw surrogate pass deployed-worker acceptance.

Full build/PostgreSQL/quality validation without complete OCR is useful test
evidence, but must report `acceptance: false`. Keep master unchanged and task 16
open until configured review covers the initial selection and all corrections.
