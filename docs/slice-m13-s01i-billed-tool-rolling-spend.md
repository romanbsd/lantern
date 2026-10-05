# M13-S01i: authoritative billed-tool rolling-spend previews

## What operators can use

Current-policy previews and saved-draft simulations now read authoritative
accounting for the exact `billed_tool_call` capability tuple. A configured
ceiling can produce a checked result instead of always refusing missing data.
These results remain advisory: no dispatch, approval, reservation, settlement,
or approval-free execution is enabled by this slice.

The reader runs in the same read-only, repeatable-read PostgreSQL transaction as
application controls, capability pause and policy revisions. Current and draft
policies each receive a snapshot pinned to their own revision, digest, period
and the same server-owned proposal timestamp. Client-supplied snapshots remain
forbidden. Snapshot IDs identify this read; snapshots are not yet durable
dispatch attestations.

## Accounting rules

- Settled actual costs use the half-open UTC window `[windowStart, asOf)` and
  immutable settlement timestamps, not reservation month or creation time.
- All currently reserved estimates count, including old or ambiguous calls.
  Reservations finalized at or after the cutoff count conservatively as held
  estimates (or known actual cost when larger); they cannot disappear or hide
  an overrun between the captured clock and ledger read.
- Only canonical application/capability/action attribution is summed. Other
  applications and known different capabilities do not contribute.
- Any unclassified exposure in this application makes accounting unavailable.
  This includes unclassified model/operator reservations as well as
  legacy billed-tool reservations: there is no trustworthy exclusion classifier
  yet. Recent unattributed settlements likewise refuse; released costs before
  the cutoff and settlements older than the window do not contribute.
  M13-S01j now explicitly classifies new Eve model reservations, allowing proven
  model costs to be excluded; historical and manual costs remain unknown.
- Missing settlement accounting or totals outside the canonical int64 money
  range refuse instead of becoming zero. Database failures propagate.
- Unsupported action kinds still return `rolling_spend_unavailable` when a
  ceiling is configured. No cost attribution is inferred from tool names.

The evaluator adds the proposed spend to settled plus outstanding micros using
integer arithmetic. Equality with the ceiling is permitted; one micro above
is denied. Preview proposals describe **new, unreserved work**. They must not
be used to reauthorize an already-reserved call by double-counting or silently
excluding its reservation; dispatch-time exclusion needs canonical call identity
and atomic admission in a later slice.

`limitations.rollingSpendChecked` is true only when a rolling ceiling is involved
and both evaluations have usable accounting. Other safety refusals remain
effective. Caller-supplied evidence remains hypothetical and
`dispatchPermissionGranted` remains false.

## Verify the production path

```sh
pnpm exec vitest run packages/db/test/billed-tool-rolling-spend.test.ts \
  packages/agent-runtime/test/capability-autonomy-service.test.ts \
  packages/agent-runtime/test/draft-policy-simulation.test.ts

DATABASE_URL=postgres://lantern:lantern-test@127.0.0.1:5432/lantern_test \
LANTERN_INTEGRATION_TESTS=1 pnpm exec vitest run \
  packages/agent-runtime/test/billed-tool-cost-attribution.integration.test.ts \
  packages/db/test/capability-autonomy-store.integration.test.ts \
  --pool=forks --maxWorkers=1
```

Use a disposable PostgreSQL instance. The integrated test uses real services,
canonical billed calls, budget reservations, controls and policy stores. It
checks exact ceiling boundaries, distinct draft provenance, settled actual cost,
window boundaries, old outstanding exposure, legacy incompleteness and unchanged
provider-call state. No credentialed provider is called; this is local database
proof, not production or live-VPS proof.

Validation on this slice: 51 focused unit/UI checks and 61 serialized
PostgreSQL/migration/HTTP checks passed; the full repository quality gate and
production build passed. The disposable database was removed afterward.

## Follow-on work

Add explicit classifications/cost links for remaining ledger producers and
action kinds so unrelated costs can be excluded without guessing. Persist
evaluations against canonical action/request digests, then re-evaluate and
reserve atomically at dispatch under the appropriate locks. Maintain existing
approvals and all deterministic stop gates throughout that work.
