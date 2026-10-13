# W02f — Recover an authenticated role host without crossing roles

This is a disposable two-host proof, **not production enablement or W02 closure**.
The persistent-world flag remains disabled in the production fleet. Native
RunWisp/Lantern run binding, budgets, audit, cancellation and ambiguous external
effects are subsequent gates. No provider credentials or real external writes
are used here.

## Scope and implementation

Reuse the deterministic [restart drill](../scripts/eve-restart-drill.mjs), the
existing authenticated Eve fixture and the accepted `@lantern/eve-world` adapter.
The [paired runner](../scripts/eve-role-restart-drill.mjs) creates an owned test
database and a generated non-superuser/non-BYPASSRLS owner. Both hosts use its
same credentials, with fixed `director` and `researcher` role context.

Role context is a trusted host partition, not application authorization or a
defense against arbitrary SQL/host compromise. Application/run binding and
canonical policy enforcement remain the native integration gate.

Both original turns checkpoint one effect and block before release. A bounded
barrier positively observes each host's own `message.received` trace and checks
the peer's session. Eve's finite snapshot API can return an empty event stream
with a locally synthesized requested identity rather than HTTP 404. Accept
only that empty stream or a typed 404 **after** the positive own trace; never
equate a successful status or echoed session ID with access to foreign data.

The director host stops gracefully and restarts. The researcher is an
uninterrupted control, not another restart pass. Reattach original sessions
without submitting a new turn, replaying a tool or unlocking queue rows. Each
must complete with the exact fixture output, one independently counted effect
and the original persisted run ID owned by the expected role. Aggregate effect
counts derive from completed child proofs, not a nonexistent aggregate effect
file. Common finalization preserves cleanup/report failures as failed evidence.

## Run the local diagnostic

Build workspace exports first and use only an explicitly disposable test URL:

```sh
DATABASE_URL=postgres://lantern:lantern-fixture@127.0.0.1:55443/lantern_test \
  node scripts/eve-role-restart-drill.mjs
```

The fixture administrator needs CREATE ROLE/DATABASE privileges. The hosts do
not receive this administrator connection, production configuration or provider
keys. Child and aggregate reports/logs are retained in owned temporary
directories; the owned database and role are dropped only after host cleanup.
Failed child proofs are not silently accepted by the aggregate.

The Ubuntu administrator has CREATEDB/CREATEROLE, not superuser, and a generated
password. It receives ownership membership only in the new fixture role; the
hosts still receive only that role's non-superuser credentials. Seeding refuses
existing state: use a fresh container, never adopt a retained or unknown seed.
Failed aggregate reports retain verified fulfilled-child counts; an incomplete
total is `null`, not observed zero. Failures include safe stage/cause codes,
never SQL text or credentials.

## Exercise one Ubuntu host

The fixture Dockerfile uses `ubuntu:latest`, refreshed with `--pull`. PostgreSQL
and both non-root Eve hosts run **inside the same container**, without published
ports, production mounts, privileged mode or a second database container. This
is not the native RunWisp/accounting certificate.

```bash
set -euo pipefail
mkdir -p .lantern-dev
docker build --target build -t lantern-w02f-release:local .
docker build --pull -f deploy/docker/Dockerfile.role-restart \
  -t lantern-w02f-ubuntu:local .
docker run --name lantern-w02f-ubuntu --label lantern.fixture=w02f-ubuntu \
  lantern-w02f-ubuntu:local > .lantern-dev/w02f-ubuntu-host.log 2>&1
```

Keep the owned stopped container until its report paths and exit code have been
checked; copy the referenced fixture directories before cleanup. Do not remove
an existing container merely because its name matches an example.

The normal Docker build must copy `patches/` before `pnpm fetch`, because the
lockfile references the pinned queue-ownership and graceful-shutdown patches.
Removing those patches to make packaging succeed is not an alternative.

## Adverse-case matrix

| Case                                                        | Required result                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------- |
| Unknown/injected role or unsafe database                    | Refuse before host dispatch                                |
| Missing/wrong HTTP auth                                     | Typed 401 before turn; repeat after replacement            |
| Empty own trace, foreign events, forged/unavailable refusal | Fail barrier; neither report grants acceptance             |
| Duplicate role or shared app/session identity               | Refuse pair evidence                                       |
| Peer fails before checkpoint                                | Bounded barrier failure, host cleanup and retained reports |
| Forced termination, incomplete turn or repeated effect      | Fail proof; never unlock/replay                            |
| Wrong persisted owner/run or missing control                | Fail aggregate                                             |
| Cleanup or report persistence failure                       | Failed evidence, never an unpersisted success              |

## Verification status

Implemented and locally exercised at `ff9c012` (initial implementation
`6afdac3`, correction batches `bdf4a82` and `ff9c012`). The macOS diagnostic pair passes; the first
status-only foreign-read probe failed and was replaced with independently tested
snapshot-content semantics. The initial Linux build refused because patches
were unavailable before fetch; the normal Dockerfile now supplies them. The
latest-Ubuntu run resolved to Ubuntu 26.04.1 LTS and passed both original sessions,
graceful director restart, correct persisted owners and exactly two aggregate
effects. Failed attempts exposed an existing UID 1000 and unwritable shared
compiler caches. Use a system account and private per-host cache directories,
not writable shared dependencies.

The final Ubuntu rerun also passed with a CREATEDB/CREATEROLE administrator,
explicit environment preservation, fail-closed seed probe, own-property world
lookup and safe unusual-error handling. Reports preserve original session IDs
and persisted role owners; the researcher remains uninterrupted. Independent
effect files each contain exactly one matching application/session record.

Retained local evidence (ignored, never production credentials):

- `.lantern-dev/w02f-ubuntu-host-final.log`,
  `.lantern-dev/w02f-ubuntu-final-pair/report.json`, and final director/researcher
  reports and independently counted effect files.
- Initial OCR reached complete 7/7 coverage after resume. The first correction
  review timed out; its resume covered all four files but a filename incorrectly
  supplied to a graph symbol lookup caused one tool failure. Neither is clean
  evidence. Verified findings were fixed; the proposed removal of the outcome
  length check was declined because it independently detects malformed/excess
  outcomes.
- Final configured OCR:
  `.lantern-dev/review-02e87257-8982-4fb2-8682-5d3f0d952cb2/report.json`:
  four files, zero findings, zero tool failures, complete coverage. No
  provider/model overrides. Tests/docs were inspected locally.
- Serialized build/PostgreSQL/quality:
  `.lantern-dev/validation-suite-7f946524-2256-4468-9bf2-10fd960d016c/report.json`:
  build passed; 522 PostgreSQL tests in 76 suites; 4,119 quality tests passed,
  102 expected skips, plus 23 VCR tests. Coverage: 86.85% statements, 80.89%
  branches, 85.31% functions, 88.04% lines. Focused checks: 53 tests.

The test pass started while OCR ran on frozen source. Its wrapper's
`acceptance` is therefore **false** (`review: not_supplied`), not a combined
acceptance certificate. A separate post-run check using `reviewEvidence`,
`fingerprint`, `testCounts` and `testFileCounts` verified clean raw review
coverage, all passing phase logs, identical range `6afdac3..ff9c012` and input
SHA-256 `46ae35b0d2c2793fcabd80a5e32fddbab6d75c619a4e2a9a451b0970cb23be86`.
This records matching independent evidence honestly without rewriting the
original reports or repeating expensive unchanged checks just to attach a field.

Next coherent gate: recover the governed native RunWisp host while preserving
Lantern application/run binding, budget settlement, audit and completed output.
Include cancellation/late-result and ambiguous external-effect refusal proofs.
Do not switch on the production persistent world before those gates pass.

Delivery wave remains 1/8 (12.5%); live gates remain 0/6 certified.
