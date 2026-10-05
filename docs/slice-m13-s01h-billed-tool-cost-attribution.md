# M13-S01h: canonical billed-tool cost attribution

Status: implemented and locally tested. This slice links **billed-tool calls**
to their costs; it does not link unrelated external actions, produce rolling
snapshots, or enable approval-free dispatch. Configured rolling ceilings still
deny with `rolling_spend_unavailable` in previews and simulations.

## What changes for operators

Apply the normal Lantern migrations before restarting the API/worker. Migration
`0069_budget_call_attributions.sql` adds immutable cost identities without
guessing historical attribution. No new credentials, service or configuration
are required.

Existing authorized billed calls without attribution cannot receive fresh
provider execution authority. Historical settled/released results can still be
replayed through authorization, and in-flight provider outcomes can still be
recorded and settled. Do not repair history by guessing the current tool policy
or changing SQL identities. There is no retrospective attribution/backfill
workflow in this slice; retain such costs as unknown until a reviewed migration
can establish their actual provenance.
An older `preparing` call whose reservation committed without attribution also
refuses the new attributed retry with `IdempotencyConflictError`; the reserved
exposure is retained. This deployment-boundary refusal is intentional, rather
than automatically attaching today's capability to an unproven historical cost.

The operator budget-reservation endpoint rejects `billedToolAttribution`.
Model/Eve authorization input also rejects it. Only the canonical billed-tool
service supplies the exact stored call ID, server-owned capability and fixed
`billed_tool_call` action type.

## Production path and guarantees

`BilledToolCallService.authorize` prepares the canonical call, then invokes
`PostgresBudgetStore.reserve`. The reservation and its cost identity commit in
one transaction. The identity exists **before** attaching the reservation to the
call, so a crash at that boundary leaves recoverable, attributable outstanding
exposure rather than an unlinked cost. A retry reuses the original reservation
and identity; changing attribution changes the idempotency digest and is refused.

The `budget_call_attributions` record contains application, reservation and
billed-call IDs, capability, action type and creation time. Composite foreign
keys enforce application isolation; each reservation and each billed call have
at most one identity. The database verifies matching application, run, tool and
estimate against a prepared call and reserved ledger row before insertion.

Authorization reads this identity back from PostgreSQL before returning execution
permission. Dispatch rechecks it against the current server tool policy. Missing
or mismatched identities refuse execution. The database also requires an
outstanding reservation when an attributed call enters `executing`.

Identity fields cannot be reassigned, directly deleted or truncated. Application
parent deletion cascades are preserved; deleting an individual call/reservation
cannot erase its attributed cost while the application exists. Linked reservation
and call identities cannot drift. Settlement state remains mutable through the
existing provider-outcome protocol: the call first stores a durable outcome,
then its exact actual cost is settled, or a staged cancellation releases funds.
Manual release/settlement of an attributed reservation without that matching
outcome is refused. Numeric micros compare numerically, including valid
leading-zero representations. Cost overruns are retained before failure is
reported. Ambiguous calls keep their reserved exposure and cannot automatically
replay.

## Evidence and reproducible checks

Contract and HTTP tests refuse operator/model accounting injection; service tests
assert the reservation receives the stored call ID and refuses missing/foreign
capability attribution before dispatch. PostgreSQL tests exercise the actual
service and stores, not mock SQL:

```sh
pnpm exec vitest run packages/contracts/test/budget-attribution.test.ts \
  packages/agent-runtime/test/billed-tool-call-service.test.ts \
  packages/server/test/operator-routes.test.ts

LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run \
  packages/agent-runtime/test/billed-tool-cost-attribution.integration.test.ts \
  packages/db/test/billed-tool-call-store.integration.test.ts \
  packages/db/test/postgres-budget-store.integration.test.ts \
  --pool=forks --maxWorkers=1
```

The second command needs the normal disposable test `DATABASE_URL`. It verifies
concurrent duplicate authorization, crash recovery, settlement, cancellation,
ambiguous exposure, cost overrun retention, SQL identity protections,
cross-application reads and atomic rollback of mismatched links. These are local
database tests, not credentialed provider or live-VPS proof.

Implementation paths: shared contracts in `packages/contracts/src/budgets.ts`,
the existing budget store in `packages/db/src/budget-store.ts`, migration `0069`,
and the production writer/reader in
`packages/agent-runtime/src/billed-tool-call-service.ts`.

## Next slice and remaining compromises

1. M13-S01i now provides [authoritative rolling previews](slice-m13-s01i-billed-tool-rolling-spend.md)
   for the exact billed-tool tuple. Count
   settled costs in `[windowStart, asOf)` and all relevant outstanding exposure,
   including old unresolved reservations. Unknown legacy attribution must make
   the read incomplete/unavailable, never silently become zero.
2. Link costs for other action kinds explicitly to their canonical identities.
   This slice deliberately does not assign an agent run's whole cost to an
   `external_actions` record or infer scope from tool names.
3. Persist policy evaluations against action/request digests and policy revisions,
   then serialize re-evaluation and reservation at dispatch. An advisory preview
   is not reusable execution permission, and a cost identity is not an autonomy
   grant.
4. Add a reviewed recovery path for legacy authorized calls only when their
   original mapping is provable. Keep uncertain provider outcomes unreplayed.

The existing monthly budgets, human approvals, kill switches and provider policy
checks remain authoritative. No new accounting store replaces the budget ledger;
the new table is its immutable identity join, with an active production writer
and reader.
