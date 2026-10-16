# W02l — actual deployed-worker bootstrap

Status and current acceptance evidence: shared board task 16 (implementation),
child 19 (review coverage), and child 20 (verified corrections). These track one
slice, not three delivered outcomes. Original implementation base `4f6a16d`;
closeout reconciles accepted master `4fd7312` without discarding earlier evidence.
Do not enable production or close W02 from a local proof.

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

The closeout gates structured fixture checkpoints to the initial logical task and
tests subsequent continuity turns independently. It also excludes nested private
directories even inside allowlisted vendor trees, diagnoses missing run evidence,
and shares the control-scenario predicate. Docker COPY conformance checks both
private sentinels and retained public vendor source. OCR MCP launchers use PATH
resolution so a Homebrew Node upgrade cannot leave a deleted Cellar executable
in their configuration. None of these changes enables production persistence.

### Closeout review dispositions

The first message-count guard failed the real deployed-worker drill: Eve 0.77
includes client-context scaffolding among the mock's user-role messages. The
fixture instead recognizes the explicit checkpoint task and refuses repeated
task intent; a regression uses the actual installed Eve mock normalization, not
just a callback surrogate. Runtime-only structured mode is installed after the
fixture build, alongside runtime credentials.

Verified fixes also reject C1 credential controls, deeply freeze the independent
expected result, reuse every control-scenario predicate, and remove duplicate
Docker exclusions while preserving precedence after vendor allowlists. Foreign
scope checks compare the complete, deterministically ordered snapshot with
type-aware equality; narrowing it to selected fields would weaken the refusal
proof. PostgreSQL's default bigint parser returns strings, but the comparison no
longer relies on JSON serialization either.

Automatic restart on a health-port bind race is deliberately not added: the
worker may already have dispatched jobs. The owned proof uses an isolated host,
checks process outcomes and full queue/result evidence, and fails rather than
blindly launching a replacement. The two checkpoint tools retain separate Eve
authoring declarations; both already share the effect implementation in
`checkpointFixtureEffect`. A factory for these tiny declarations is not required
to fix duplicated business logic.

The one approved 64k OCR context probe progressed from 6/10 to 7/10 files but
still exhausted the total budget with a tool failure. It did not establish a
useful improvement. The saved ceiling stays 500k; subsequent reviews use the
configured settings. Historical partial reports remain incomplete evidence.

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

## Retained evidence — 2026-10-14

Runtime source: `28ea1cc`, branch `task/16-deployed-worker-bootstrap`, isolated
worktree `.worktrees/task-16-w02l`. At that earlier snapshot master was `4f6a16d`
and W02l was not integrated. The following validates that runtime source, not
the later D12 reconciliation or correction batch.

- Focused: 46 tests across three files passed.
- Corrected native Ubuntu image: `925429c98407765b90db9860211a04ceb18d8b9466a72d35a9e2d3d265cf8c74`.
  Owned container `lantern-w02l-native-5` exited zero. Original job/session survived
  SIGKILL and one retry into a distinct worker: one effect, one canonical result,
  one positive synthetic settlement (1,166 micros). Auth, incomplete-auth startup
  refusal, pre-dispatch cancellation and foreign-scope refusal passed. No provider
  spending or production enablement occurred.
- Private native artifacts in the canonical checkout:
  `.lantern-dev/w02l-corrected-proof/lantern-eve-restart-64ilpE/report.json`.
  The stopped owned container retains its PostgreSQL state for investigation.
- Stable test report in the task worktree:
  `.lantern-dev/validation-suite-6182256a-9b37-44dc-af62-b700cf591778/report.json`.
  Build passed (120s), PostgreSQL passed (150s: 531 tests, 77 suites, no skips),
  quality passed (272s: 4,188 tests, 103 expected database-gated skips; separately
  23 strict replay tests). Coverage: 86.86% statements, 80.93% branches, 85.33%
  functions, 88.05% lines. Status passed, **acceptance false**; review not supplied.
- Initial OCR latest report:
  `.lantern-dev/review-ff7bc9c9-9056-459f-ace9-722d069a5e95/report.json` (6/8 covered).
  Single-file recovery:
  `.lantern-dev/review-groups-2f9afd96-23ff-4fc3-8e55-8f0580121ed5/report.json` (failed).
  Correction range:
  `.lantern-dev/review-6c84c99b-2675-49c5-b641-53588cf1d8ec/report.json` (2/4 covered,
  no reported findings, incomplete). All earlier attempts and raw sessions remain.

Next action: resolve configured OCR completion without silently changing its
provider/model, weakening coverage or repeating zero-progress budget loops.
Use [the compact review brief](review-brief-w02l-deployed-worker-bootstrap.md)
for new OCR invocations; this full evidence document exceeds the wrapper's brief
limit. Old reports apply only to their exact recorded commits/fingerprints, not
the later documentation closeout. Resume on that unchanged source or start a
fresh range explicitly after input changes; never relabel stale evidence.
Any limit/preset policy change needs explicit agreement. Review all uncovered
source and corrections before integration; current gates do not grant acceptance.
After acceptance, prioritize W02's operational systemd/live-provider exit rather
than another fixture-only diagnostic permutation. Readiness remains 1/8 delivery
targets (12.5%) and 0/6 certified production gates; local runtime progress is not
another closed target.

## D12 reconciliation and correction batch

The integrated first review covered 2/8 files before its aggregate budget was
exhausted. It is incomplete, not clean evidence. Its four findings were verified
and batched: refuse whitespace-only passwords while preserving exact nonblank
secrets; diagnose malformed token usage explicitly; use a per-launch health port;
name fixture pricing and discard-host configuration. Independent settlement
arithmetic still expects exactly one micro per token rather than deriving success
from the same configuration used by the child.

A real image inspection also found private `.lantern-dev` artifacts in the local
release image. Docker context now excludes developer state, local worktrees,
task-board/runtime state, and nested environment files. The opt-in regression
exports a real scratch-image COPY context and checks private sentinels are absent
while public source remains:

```sh
LANTERN_DOCKER_CONTEXT_CONFORMANCE=1 ./node_modules/.bin/vitest run scripts/test/docker-context.test.ts
```

Verify the corrected release image independently before native acceptance.
Earlier images remain local only and are retained as non-accepted evidence.
