# M13-S01k: atomic billed-tool dispatch admission

**Breaking prerequisite:** billed public-data calls now require an explicitly
activated application policy. A budget reservation or successful preview is not
execution permission. Nothing is activated automatically on upgrade.

## Enable the existing public-data tool

In **Applications → application → Autonomy**, select capability
`market.research.public_data` and action type `billed_tool_call`. Have a human
review and activate a `bounded_spend` policy with these deliberate bounds:

- Permit read-only, reversible work at risk class 1 and audience `internal`,
  size 0. The adapter's deterministic profile cannot be supplied by the agent.
- Set the per-action USD-micro limit and optional rolling ceiling/window to the
  operator's intended spend. Monthly application and portfolio budgets still
  apply when funds are reserved.
- Set minimum evidence to 0 only if this policy deliberately permits collecting
  public data without pre-existing evidence. This tool does not manufacture
  evidence citations to satisfy a stricter policy.
- Enable application external actions, authorize an enabled UnifAPI connection
  with `unifapi.public_data.read`, and keep capability/global stops released.
  The canonical parent run must still be `running`.

Other tools do not inherit this profile. Proposal-only, draft-only, missing,
expired, paused, out-of-window or insufficient-evidence policies cannot dispatch
this billed call. `require_approval` is a refusal here: this slice does not add
an approval bypass or an approval-to-dispatch bridge.

## Transaction and audit seam

`BilledToolCallService.dispatch` uses the canonical PostgreSQL call store.
Admission locks the application and call, the exact policy tuple and capability
pause, global stop, application controls, parent run, connection, and held
reservation. Reservation creation and settlement/release use the same
application-first lock order, serializing ledger changes against admission.
Admission uses `FOR NO KEY UPDATE` on the application: status/ledger mutations
still serialize, while policy-command foreign-key key-share checks can finish
when dispatch is waiting for their tuple lock. An actual PostgreSQL blocked-tuple
race verifies both transactions complete without a deadlock.
The server reads its clock after waiting for admission locks.

The shared deterministic evaluator consumes current policy and authoritative
ledger totals in this same transaction. For an already-held call, the reader
excludes **only its verified canonical reservation**, records that ID in the
snapshot, and adds the call estimate once. The evaluator rejects a snapshot
whose exclusion does not match the dispatch reservation. Other outstanding
exposure, windowed settlements, and unknown exposure retain the existing
conservative accounting rules. Verified Eve model costs remain in monthly
budgets, not in a billed-tool rolling ceiling.

Migration `0071_billed_tool_admissions.sql` adds immutable, application-scoped
allow/refuse records: call/request digest, reservation, policy identity,
deterministic proposal, evaluation and snapshot, hard guards, and server time.
A refusal commits before the store throws, leaving the call `authorized` and
funds held. A successful decision and `authorized → executing` transition commit
together. The database rejects entering `executing` without a matching admitted
record inserted in the same transaction; historical proofs cannot be reused.
Records cannot be edited, individually deleted or truncated; deleting their
application removes them with the rest of that application's operational state.
The policy foreign key is migration-owned because policy tables are currently
SQL-only, not represented in Drizzle's metadata.

The service logs refusals as `billed_tool.admission_denied` with scoped IDs and
reason codes; normal dispatch/outcome/settlement logs remain in place. Unexpected
store failures propagate to the existing runtime error path.

## Refusal and recovery

Inspect the scoped admission rows and reason codes, then correct the relevant
operator-controlled configuration. A fresh dispatch attempt on an **authorized,
unexecuted** call performs a new evaluation and creates a new record. It does
not reuse an old preview or decision. Cancellation can explicitly stage a
release outcome and release that reservation through the existing service.
Refusal itself never silently releases funds or invokes the provider.

Executing and ambiguous calls are never automatically replayed. Reconcile them
using their durable provider outcome before settling or releasing money.
Terminal result replay does not grant another provider invocation.

## Limits and verification

The linearization point is the database admission commit, not provider HTTP.
A stop applied afterward cannot undo already-admitted work; a crash between
commit and HTTP leaves an executing call requiring reconciliation. There is no
claim of an atomic PostgreSQL/external-provider transaction.

This slice covers only the existing reviewed UnifAPI public-read tool. External
mutations retain their separate approval/action gates; other action-kind cost
links, canonical dispatch profiles and evidence hydration remain follow-ons.
Admission records are stored but do not yet have a dedicated dashboard browser.

Reproduce local database checks with a disposable normal `DATABASE_URL`:

```sh
LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run \
  packages/db/test/billed-tool-call-store.integration.test.ts \
  packages/agent-runtime/test/billed-tool-cost-attribution.integration.test.ts \
  packages/db/test/capability-autonomy-store.integration.test.ts \
  packages/db/test/postgres-budget-store.integration.test.ts \
  packages/db/test/migrations.test.ts --pool=forks --maxWorkers=1
./scripts/quality.sh
```

The tests exercise actual stores and the production service: own-reservation
exclusion, competing exposure, persisted refusals, policy retirement, capability
and platform stops, revoked connections, cancelled runs, immutable records,
concurrent dispatch, SQL bypass refusal, cancellation and application deletion.
These are local PostgreSQL checks, not live provider or VPS proof.

Local verification passed: 129 focused/real-PostgreSQL checks, 67 focused
service/core/contract tests, full quality (3,448 tests and 23 recorded-session
tests), final lint/typechecks and runtime rebuild, and the production Eve/Payload
build. Coverage: 87.88% lines, 86.65% statements, 85.15% functions, 80.51%
branches. The disposable database was stopped after testing.

OCR used its configured provider/model without overrides. The original range
review and one resume were partial: four files still timed out (migration,
Drizzle schema, admission store and admission evaluator). All six returned
findings were checked against source and addressed. Separate reviews of the
lock-order correction and first four finding fixes completed with zero new
findings. This is not a claim of complete OCR coverage; SQL, tests and docs were
also inspected locally and the real PostgreSQL regression set passed.

Next bounded follow-on: expose scoped admission history and deterministic refusal
details in the operator dashboard, with policy/reservation links. Keep that
workspace read-only; it must not replay executing calls, mutate admissions, or
turn historical allow records into execution permits.
