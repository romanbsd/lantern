# Development seams and failure recipes

Current source is authoritative. Hindsight explains why; the structural graph
locates code; tests prove behavior. This map is a starting point, not a second
manually maintained architecture or an assertion of exhaustive graph coverage.

## Find the authoritative seam

| Change                     | Contract / authority                                                                      | Transport / projection                                                        | Test recipe                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Operator mutation          | `packages/contracts/src/operator.ts`; domain service in `packages/server/src`             | `operator-command-service.ts`; Payload command relay in `apps/cms`            | Service refusal/replay tests plus actual authenticated relay                   |
| External action / dispatch | `packages/db/src/external-action-store.ts`; admissions and provider checkpoints           | `packages/agent-runtime/src/external-action-runtime.ts`                       | Real transaction races, budgets, rollback, cancellation, late outcomes         |
| Mastodon recovery          | `mastodon-dispatch-store.ts`, `mastodon-dispatch-gap-store.ts`, recovery acceptance store | Recovery services and worker handlers; `OperatorMastodonRecoveryJudgment.tsx` | Shared publisher harness + separate PostgreSQL admission suite                 |
| Evidence                   | `packages/core/src/evidence.ts`; `packages/db/src/evidence-store.ts`                      | Collectors normalize provider claims                                          | Scope, provenance, immutable correction and generic-source refusal             |
| Eve fleet                  | `eve_fleet_agents`; `packages/eve-fleet`                                                  | Operator commands → RunWisp; Payload views                                    | Desired state, advisory lock, generated config; no extra process control plane |
| Memory                     | Operational PostgreSQL owns facts; `packages/memory` derives Mnemon records               | Recall authorization and canonical hydration                                  | Isolation, valid citations, stale facts, no memory-to-authority shortcut       |

The UI lives in `apps/cms`, not removed `packages/ui`. Locate exact symbols using
graph search/trace and verify touched-path coverage; read missed source ranges.

## Build/import recipe

Workspace imports resolve `dist`. Build changed packages and their dependencies
before integration tests. Do not run a source mutation alongside a build or suite
using shared artifacts. `dev-check` performs dependency builds before affected
typechecks. Final production packaging remains `scripts/build.sh`.

## PostgreSQL recipe

- Enable with `LANTERN_INTEGRATION_TESTS=1`; reuse normal `DATABASE_URL`, never
  `TEST_DATABASE_URL`. `test-support/database-url.ts` refuses production-looking
  database names and strips ORM-only schema parameters.
- Use a disposable database and a unique owned schema. Existing publisher setup
  serializes extension bootstrap using advisory lock `724651989` and executes
  committed migrations into that schema.
- Run database suites with `--maxWorkers=1 --no-file-parallelism` when they each
  install extensions. Drop only the schema created by that suite.
- Applied migration checksums are immutable. Add a new migration; never edit an
  already applied one to accommodate a later test.
- Raw external-action fixtures must set `next_attempt_at >= created_at`
  explicitly; do not compare a host-created timestamp with PostgreSQL's default
  clock. Repository-only publication fixtures also need runtime finalization
  before admitting compensation: the one-open-action-per-document constraint is
  intentional. See `payload-draft-repository.integration.test.ts`.
- `social-publisher-admission.integration.test.ts` owns real dispatch/admission
  transactions; it is selected only when integration is explicitly enabled.
  The unit publisher file no longer loads those database/server fixtures merely
  to report a skipped suite. `packages/agent-runtime/test/social-publisher-harness.ts` owns shared
  action/adapter fixtures and independent side-effect recordings.

### Nullable checkpoint fields

The pinned `postgres` driver binds `sql.json(null)` as SQL NULL, not a JSONB
literal `null`. `COALESCE` therefore preserves an old JSON value instead of
clearing it. When an API distinguishes omitted fields from explicit null, use
an explicit presence check (`CASE`), not `COALESCE`. Do not mechanically change
other columns whose contract intentionally preserves known values.

See [Eve binding checkpoint](../packages/db/src/eve-run-binding-store.ts) and
its [real PostgreSQL regression](../packages/db/test/eve-run-binding-store.integration.test.ts):
omission preserves, explicit null clears, and stale cursors cannot resurrect.
[Recovery ledger tests](../packages/agent-runtime/test/eve-recovery-ledger.integration.test.ts)
also cover structured-result/text precedence and clearing old output/error
on a new turn. A SQL-tag mock cannot establish the driver's null semantics.

## Recovery adverse-case checklist

Before writing implementation, name the expected refusal or result for each
applicable case: foreign app/actor, changed attempt/digest, conflicting nonce,
missing evidence, live lease, absent provider usage, late result, cancellation,
rollback, unknown provider outcome, and ambiguous UI response.

- Replay persisted receipts before validating mutable current state.
- Hold application/action locks until transaction completion. A stronger row lock
  is not automatically safer: Mastodon gap quarantine uses `FOR NO KEY UPDATE`
  to avoid a start-checkpoint / foreign-key `KEY SHARE` deadlock with late results.
- PostgreSQL timestamps retain microseconds; JS `Date` floors to milliseconds.
  Compare exact expiry in SQL against the same recorded clock used by the guard.
- A gap is immutable local missing-result inference, not a fabricated provider
  response, success claim, retry authorization, or automatic guard release.
- UI request IDs survive ambiguous retry. Do not remount a form on a digest prop
  change if that would discard an unresolved logical operation.
- Test provider POST count, resulting domain rows and retained actual outcomes,
  not merely HTTP status or a mock call.

## HTTP and audit recipe

For service-key fixtures, use trusted service ID `payload-cms`, not `lantern-cms`.
The production relay supplies the actor; clients cannot mint arbitrary identities.
Where applicable provide `sessionResolver: async () => null` and the explicitly
trusted origin. Preserve the Supertest address-family patch until the independent
same-port test proves upstream correctness.

Audit is post-commit confirmation where designed: an audit fault can occur after
the domain write. Replay the same logical operation to repair confirmation; do
not invent a new request or automatically repeat provider I/O. Audit dual-writes
operational logs; do not duplicate the same logger event afterward. Never print
credentials or raw provider bodies while collecting diagnostics.

## Review recipe

### CMS typed lint and untrusted values

Run `pnpm --filter @lantern/cms lint` for authored CMS source; root quality uses
the same strict rules and the CMS TypeScript project. Generated Payload types,
migrations, framework config and CMS tests are explicitly outside this lint
selection; typecheck/build and behavior tests remain separate checks.

Do not remove runtime guards merely because generated types or an `as` cast
make them look unnecessary. Payload draft saves can skip required-field
validation; response error fields can be null despite client-side assertions.
Widen unvalidated values to `unknown` and narrow their actual runtime shape.
Keep definite refusals distinct from uncertain outcomes. Examples:
`learn-draft-preview.test.tsx`, `operator-reliability-decision.interaction.test.tsx`,
and the real ESLint coverage canary in `scripts/test/cms-lint.test.ts`.

### Committed review evidence

Use `scripts/review-slice.sh`; inspect its summary and raw findings. Partial,
budget-exhausted, missing-field, failed-tool and skipped reports are unreviewed,
even with zero findings. Resume the exact unfinished input; review verified fixes
as a new range. Local inspection covers tests/docs excluded by OCR defaults.

## Supervised Eve shutdown and generated fleet artifacts

RunWisp must exec the shell-quoted launcher, and the launcher must exec the built
Eve server itself. The CLI starts a child server: native W02h experiments produced
exit `-1` and truncated drains through that tree. Direct supervision produced the
expected SIGTERM exit `143`; inspect retained worker logs as well as supervisor
state. Reject missing builds and role-key traversal. Connection cleanup closes
only pools owned by the client, never injected pools or caller-mutated ownership.

Rebuild changed RunWisp exports, explicitly regenerate with
`node scripts/render-eve-fleet-seed.mjs`, then commit all changed artifacts before
OCR. Build and quality use `--check` and fail on drift/missing files without
rewriting source. The first W02h build invalidated its snapshot by silently
regenerating a tracked seed; never reuse that report as acceptance.

Examples and regressions: `packages/runwisp/test/client.test.ts`,
`packages/runwisp/test/renderConfig.test.ts`, `packages/runwisp/test/reliability.test.ts`,
`scripts/test/render-eve-fleet-seed.test.ts` and
[W02h actual-host evidence](slice-w02h-runwisp-canonical-recovery.md#accepted-local-evidence).

## Native queue proof recipe

Bootstrap the fresh owned Workflow world before creating Lantern's pg-boss schema:
the shared restart harness intentionally refuses existing pg-boss/legacy staging
data rather than allowing world migration to adopt another subsystem's queue.
W02i starts its queue producer only after that ownership check. Keep world and
Lantern transports separate.

Use `AgentRunCoordinator.create`, never direct SQL `agent_runs` admission, for a
real queue proof. A killed worker is recovered by lease expiry and pg-boss's normal
retry path; never manually unlock or change terminal state. A short lease/polling
override is fixture-only; production defaults stay unchanged. Compare original
job/session, retry count, separate PIDs, effect, reservation, result and audit
independently. Installed pg-boss SQL uses `retry_count`, while its API maps that
column to `retryCount`; verify installed schema before accepting review claims.

Private worker IPC/database URLs must be validated before constructing a pool or
advertising readiness. Validate shell mode before seeding a fixture. Attempt both
runtime and pool cleanup, aggregating failures with the primary fault. Shared
failure recording must preserve the caller's component/event identity. Examples:
[native queue worker](../scripts/eve-native-queue-worker.mjs),
[regressions](../scripts/test/eve-native-queue.test.ts) and
[accepted proof](slice-w02i-real-queue-recovery.md#accepted-evidence).

## Native cancellation and refusal recipe

Hold only the intended canonical run after the real Eve handler has persisted
output and settled budget, before returning to `AgentWorkerRuntime`. Validate the
private run UUID before pool/readiness. Cancel through `AgentRunCoordinator`, then
release that same run. Wait for the durable cancellation-result audit marker,
not merely non-null output: result/message/audit persistence has separate steps.
The barrier timeout must be below the explicit queue lease and fail non-retryably;
never re-arm completed work after a fixture control failure.

Typed `BudgetExceededError` is a deterministic non-retryable refusal, not a
transport failure. Keep generic persistence/network errors retryable and do not
trust forged names/flags. The canonical run can be `dead_letter` while pg-boss
reports its handling `completed`; inspect both plus refusal reason, attempt count,
reservation absence and backend state. An unbound intent is not provider dispatch.

One Eve session may own multiple underlying Workflow rows. Require the original
session and compare role-scoped IDs before/after a no-dispatch case rather than
assuming one row. Rehydrate JSON effect evidence with the scoped validator after
refusal; whitespace line counts are not evidence. See
[W02j evidence and remaining boundary](slice-w02j-native-cancellation.md).

## Native unknown-creation recipe

Use the fixture-only loopback response-loss boundary in
`scripts/eve-native-ambiguity.mjs`, not a mocked client or a replacement turn.
Forward one real create, discard identity/response without retaining bodies,
drain the accepted backend execution, then observe the original queue retry.
HTTP 2xx is only transport evidence: require one independently observed scoped
effect and actual Workflow session. An unresolved canonical intent is `creating`,
not `active`; preserve its positive held reservation and unknown actual cost.

Producer and worker must choose the same lease: baseline 10 seconds, or 60 only
for the configured late-result cancellation barrier. Require unique database
rows explicitly; counter/listener/drain faults and primary/cleanup failures make
the proof incomplete. Test foreign get/cancel through the real coordinator with
full before/after original state and no foreign state, not forged private runs.
Behavioral examples: `scripts/test/eve-native-ambiguity.test.ts`;
[accepted native proof and next bootstrap gap](slice-w02k-native-ambiguity.md).
