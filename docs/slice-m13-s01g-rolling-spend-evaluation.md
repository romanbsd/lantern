# M13-S01g: fail-closed rolling-spend evaluation

Status: evaluator and production missing-data path implemented. Authoritative
snapshot sourcing, reservation and dispatch enforcement are **not implemented
by this slice**. Existing human approvals, budget controls and kill switches
remain mandatory.

## Outcome and implementation

Previously a bounded-spend policy could return `authorize_without_approval`
while its configured rolling ceiling was merely reported as metadata. The
canonical evaluator now consumes an internal `AutonomyRollingSpendSnapshot`
or denies that policy's evaluation. This slice introduced missing-data denials
in previews and saved-draft simulations. M13-S01i now supplies authoritative
billed-tool snapshots when accounting is complete; missing or unsupported
accounting still produces `rolling_spend_unavailable`, including zero-spend proposals.

Implemented seams:

- Contracts define a strict internal snapshot and stable rolling reason codes.
  Operator/model proposal schemas still refuse accounting fields. Result
  validation refuses to soften rolling denials into `require_approval`.
- The existing pure evaluator checks the snapshot against application,
  capability/action tuple, immutable policy ID/digest, period and server time.
  An invalid or foreign snapshot is never echoed into its result.
- Exact `BigInt` accounting computes
  `settledSpendMicros + outstandingReservedMicros + proposedSpendMicros`.
  Equality with the ceiling is allowed; one micro above it is denied.
- Existing application services consume this evaluator unchanged. Their
  previews/simulations retain explicit advisory flags and do not mutate policy,
  create approvals, reserve money or dispatch provider requests.

## Snapshot contract and failure behavior

The snapshot includes an ID, `source: budget_ledger`, application and exact
capability/action scope, policy revision/digest, `periodDays`, `windowStart`,
`asOf`, settled spend and outstanding reservations. The interval is exactly
`periodDays × 86,400,000` milliseconds, measured in UTC, not local calendar days.
`asOf` must equal the proposal's server-owned timestamp. No stale-time grace
period, mismatched policy revision, negative amount or fractional micro is
accepted. Periods follow the existing policy range of 1–366 days.

| Condition                                                      | Evaluation                               |
| -------------------------------------------------------------- | ---------------------------------------- |
| Configured ceiling, no accounting or undeclared proposal spend | `deny`, `rolling_spend_unavailable`      |
| Malformed snapshot or scope/policy/period/clock mismatch       | `deny`, `rolling_spend_snapshot_invalid` |
| Valid total exceeds ceiling                                    | `deny`, `rolling_spend_ceiling_exceeded` |
| Valid total equals or is below ceiling                         | Other policy constraints still apply     |
| No configured rolling ceiling                                  | Existing per-action policy rules apply   |

A source label is not proof of truth. Only a trusted canonical accounting
reader may supply this input. Schema validation cannot prove ledger completeness
or prevent concurrent dispatch overspend. No public transport accepts it.

## Verification

```sh
pnpm exec vitest run packages/core/test/capability-autonomy.test.ts \
  packages/contracts/test/capability-autonomy.test.ts \
  packages/agent-runtime/test/draft-policy-simulation.test.ts
```

Real PostgreSQL coverage uses the existing
`capability-autonomy-service.integration.test.ts`: persisted draft simulation
and active-policy preview deny without accounting, while budget rows, audit
events and active revision state remain unchanged by evaluation. Run it with
`LANTERN_INTEGRATION_TESTS=1` and the normal disposable test `DATABASE_URL`.

## Next slice and compromises

M13-S01h delivers the first explicit cost links for billed-tool calls. See
[its scope and verification](slice-m13-s01h-billed-tool-cost-attribution.md).
M13-S01i adds [authoritative billed-tool rolling previews](slice-m13-s01i-billed-tool-rolling-spend.md).
Other action-kind links/classifications and dispatch-policy integration remain open.

1. Link billed calls/reservations and resulting costs to immutable stored
   actions under application-scoped foreign keys. Do not infer action cost from
   an agent-run capability or treat unrelated project totals as tuple totals.
2. Build a canonical reader that covers settled costs in `[windowStart, asOf)`
   and all relevant outstanding exposure, including old reservations still
   capable of settling in the window. Define exclusion of the current action's
   already-reserved amount explicitly to avoid double counting.
3. Persist the evaluation against the action/request digest and exact policy.
   Serialize re-evaluation and reservation at claim/dispatch to prevent races;
   a successful advisory preview is never reusable dispatch permission.
4. Exercise concurrent overspend, cancellation, uncertain settlement and
   shutdown-safe paths before enabling any approval-free execution.

This slice deliberately adds no orphan accounting store, new control plane or
automatic authority. It makes the unavailable-accounting state safe and visible
while the authoritative ledger integration is built.
